import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';

import type { UserRole } from '@/types/authRoleTypes';
import type { ClinicalDocumentEpisodeContext } from '@/features/clinical-documents/domain/clinicalDocumentEpisodeTypes';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import {
  createClinicalDocumentDraft,
  duplicateClinicalDocumentDraft,
} from '@/features/clinical-documents/domain/factories';
import { buildClinicalDocumentPatientFieldValues } from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeController';
import {
  buildClinicalDocumentActor,
  serializeClinicalDocument,
} from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import { executeCreateClinicalDocumentDraft } from '@/features/clinical-documents/services/clinicalDocumentUseCases';
import { recordOperationalOutcome } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { useAuditContext } from '@/context/AuditContext';
import {
  resolveClinicalDocumentExceptionMessage,
  resolveClinicalDocumentOutcomeError,
  type NotificationPort,
} from './clinicalDocumentWorkspaceActionSupport';
import { deleteClinicalDocumentFromWorkspace } from './clinicalDocumentDeleteActionController';
import { useClinicalDocumentWorkspaceImportActions } from './useClinicalDocumentWorkspaceImportActions';
import type { ClinicalDocumentSignatureProfile } from '@/features/clinical-documents/services/clinicalDocumentSignatureProfileService';

interface UseClinicalDocumentWorkspaceDocumentActionsParams {
  patient: ClinicalDocumentsWorkspacePatientContract;
  role: UserRole | undefined;
  user: {
    uid?: string;
    email?: string | null;
    displayName?: string | null;
  } | null;
  hospitalId: string;
  episode: ClinicalDocumentEpisodeContext;
  selectedTemplateId: string;
  templates: Array<{ id: string }>;
  selectedDocumentId: string | null;
  canEdit: boolean;
  canDelete: boolean;
  canDeleteDocument?: (document: ClinicalDocumentRecord) => boolean;
  notify: NotificationPort;
  setSelectedDocumentId: (documentId: string | null) => void;
  setDraft: React.Dispatch<React.SetStateAction<ClinicalDocumentRecord | null>>;
  lastPersistedSnapshotRef: React.MutableRefObject<string>;
  signatureProfile?: ClinicalDocumentSignatureProfile | null;
}

export const useClinicalDocumentWorkspaceDocumentActions = ({
  patient,
  role,
  user,
  hospitalId,
  episode,
  selectedTemplateId,
  templates,
  selectedDocumentId,
  canEdit,
  canDelete,
  canDeleteDocument,
  notify,
  setSelectedDocumentId,
  setDraft,
  lastPersistedSnapshotRef,
  signatureProfile,
}: UseClinicalDocumentWorkspaceDocumentActionsParams) => {
  const { logClinicalDocumentCreated } = useAuditContext();
  const isCreatingRef = useRef(false);
  const duplicatingIdRef = useRef<string | null>(null);
  const activeScopeRef = useRef({
    mounted: true,
    episodeKey: episode.episodeKey,
    selectedDocumentId,
  });
  useLayoutEffect(() => {
    activeScopeRef.current = {
      mounted: true,
      episodeKey: episode.episodeKey,
      selectedDocumentId,
    };
    return () => {
      activeScopeRef.current.mounted = false;
    };
  }, [episode.episodeKey, selectedDocumentId]);
  const [isCreatingDocument, setIsCreatingDocument] = useState(false);
  const [duplicatingDocumentId, setDuplicatingDocumentId] = useState<string | null>(null);

  const acceptCreatedDocument = useCallback(
    (
      document: ClinicalDocumentRecord,
      rut = document.patientRut,
      templateId = document.templateId,
      date = document.sourceDailyRecordDate
    ) => {
      void logClinicalDocumentCreated(document.id, templateId, document.title, rut, date);
      if (
        !activeScopeRef.current.mounted ||
        activeScopeRef.current.episodeKey !== document.episodeKey
      ) {
        return;
      }
      lastPersistedSnapshotRef.current = serializeClinicalDocument(document);
      setSelectedDocumentId(document.id);
      setDraft(document);
    },
    [lastPersistedSnapshotRef, setSelectedDocumentId, setDraft, logClinicalDocumentCreated]
  );

  const createDocument = useCallback(async () => {
    if (!canEdit || !user) {
      notify.warning('Permiso insuficiente', 'No tienes permisos para crear documentos clínicos.');
      return;
    }
    if (isCreatingRef.current) {
      return;
    }

    const isCurrentSession = sessionEpochGuard();
    const startedEpisodeKey = episode.episodeKey;
    const isStillActive = () =>
      isCurrentSession() &&
      activeScopeRef.current.mounted &&
      activeScopeRef.current.episodeKey === startedEpisodeKey;

    isCreatingRef.current = true;
    setIsCreatingDocument(true);
    try {
      const actor = buildClinicalDocumentActor(user, role);
      const templateId = selectedTemplateId || templates[0]?.id || 'epicrisis';
      const record = createClinicalDocumentDraft({
        templateId,
        hospitalId,
        actor,
        episode,
        patientFieldValues: buildClinicalDocumentPatientFieldValues(patient),
        medico: signatureProfile?.displayName || actor.displayName,
        especialidad: signatureProfile?.specialty || episode.specialty || '',
      });

      const result = await executeCreateClinicalDocumentDraft(record, hospitalId);
      recordOperationalOutcome('clinical_document', 'create_clinical_document', result, {
        date: episode.sourceDailyRecordDate,
        context: { templateId },
        allowSuccess: true,
      });
      const outcomeError = resolveClinicalDocumentOutcomeError(
        result,
        'No se pudo crear el documento clínico.'
      );
      if (outcomeError || !result.data) {
        recordOperationalTelemetry({
          category: 'clinical_document',
          status: 'failed',
          operation: 'create_clinical_document',
          date: episode.sourceDailyRecordDate,
          issues: [outcomeError || 'No se pudo crear el documento clínico.'],
          context: { templateId },
        });
        if (isStillActive()) {
          notify.error(
            'No se pudo crear el documento',
            outcomeError || 'Ocurrió un error al crear el borrador clínico.'
          );
        }
        return;
      }
      if (!isStillActive()) return;
      acceptCreatedDocument(result.data, patient.rut, templateId, episode.sourceDailyRecordDate);
      notify.success(`${result.data.title} creada`, 'Se generó el borrador inicial del documento.');
    } catch (error) {
      const errorMessage = resolveClinicalDocumentExceptionMessage(
        error,
        'No se pudo crear el documento clínico.'
      );
      recordOperationalTelemetry({
        category: 'clinical_document',
        status: 'failed',
        operation: 'create_clinical_document',
        date: episode.sourceDailyRecordDate,
        issues: [errorMessage],
      });
      if (isStillActive()) {
        notify.error('No se pudo crear el documento', errorMessage);
      }
    } finally {
      isCreatingRef.current = false;
      if (activeScopeRef.current.mounted) setIsCreatingDocument(false);
    }
  }, [
    canEdit,
    episode,
    hospitalId,
    notify,
    patient,
    role,
    selectedTemplateId,
    signatureProfile,
    templates,
    user,
    acceptCreatedDocument,
  ]);

  const handleDeleteDocument = useCallback(
    (document: ClinicalDocumentRecord) =>
      deleteClinicalDocumentFromWorkspace({
        document,
        canDelete: canDelete || Boolean(canDeleteDocument?.(document)),
        hospitalId,
        deletedBy: user?.email ?? '',
        notify,
        patient,
        getSelectedDocumentId: () => activeScopeRef.current.selectedDocumentId,
        isWorkspaceActive: () =>
          activeScopeRef.current.mounted &&
          activeScopeRef.current.episodeKey === document.episodeKey,
        selectedDocumentId,
        setSelectedDocumentId,
        setDraft,
        lastPersistedSnapshotRef,
      }),
    [
      canDelete,
      canDeleteDocument,
      hospitalId,
      user,
      lastPersistedSnapshotRef,
      notify,
      patient,
      selectedDocumentId,
      setDraft,
      setSelectedDocumentId,
    ]
  );

  const handleDuplicateDocument = useCallback(
    async (document: ClinicalDocumentRecord) => {
      if (!canEdit || !user) {
        notify.warning(
          'Permiso insuficiente',
          'No tienes permisos para duplicar documentos clínicos.'
        );
        return;
      }
      if (duplicatingIdRef.current !== null) {
        return;
      }

      const isCurrentSession = sessionEpochGuard();
      const startedEpisodeKey = episode.episodeKey;
      const isStillActive = () =>
        isCurrentSession() &&
        activeScopeRef.current.mounted &&
        activeScopeRef.current.episodeKey === startedEpisodeKey;

      duplicatingIdRef.current = document.id;
      setDuplicatingDocumentId(document.id);
      try {
        const actor = buildClinicalDocumentActor(user, role);
        const duplicatedRecord = duplicateClinicalDocumentDraft(document, actor);
        const result = await executeCreateClinicalDocumentDraft(duplicatedRecord, hospitalId);
        recordOperationalOutcome('clinical_document', 'duplicate_clinical_document', result, {
          date: document.sourceDailyRecordDate,
          context: { sourceDocumentId: document.id, duplicatedDocumentId: duplicatedRecord.id },
          allowSuccess: true,
        });

        const outcomeError = resolveClinicalDocumentOutcomeError(
          result,
          'No se pudo duplicar el documento.'
        );
        if (outcomeError || !result.data) {
          recordOperationalTelemetry({
            category: 'clinical_document',
            status: 'failed',
            operation: 'duplicate_clinical_document',
            date: document.sourceDailyRecordDate,
            issues: [outcomeError || 'No se pudo duplicar el documento clínico.'],
            context: { sourceDocumentId: document.id },
          });
          if (isStillActive()) {
            notify.error(
              'No se pudo duplicar el documento',
              outcomeError || 'Ocurrió un error al duplicar el documento clínico.'
            );
          }
          return;
        }
        if (!isStillActive()) return;

        acceptCreatedDocument(result.data, patient.rut);
        notify.success(
          'Documento duplicado',
          `${document.title} se copió como ${result.data.title}.`
        );
      } catch (error) {
        const errorMessage = resolveClinicalDocumentExceptionMessage(
          error,
          'No se pudo duplicar el documento clínico.'
        );
        recordOperationalTelemetry({
          category: 'clinical_document',
          status: 'failed',
          operation: 'duplicate_clinical_document',
          date: document.sourceDailyRecordDate,
          issues: [errorMessage],
          context: { sourceDocumentId: document.id },
        });
        if (isStillActive()) {
          notify.error('No se pudo duplicar el documento', errorMessage);
        }
      } finally {
        duplicatingIdRef.current = null;
        if (activeScopeRef.current.mounted) setDuplicatingDocumentId(null);
      }
    },
    [canEdit, episode.episodeKey, hospitalId, notify, patient, role, user, acceptCreatedDocument]
  );

  const isEpisodeScopeCurrent = useCallback(
    (episodeKey: string) =>
      activeScopeRef.current.mounted && activeScopeRef.current.episodeKey === episodeKey,
    []
  );

  const { handleImportJson, handleImportWithAi } = useClinicalDocumentWorkspaceImportActions({
    patient,
    role,
    user,
    hospitalId,
    episode,
    canEdit,
    notify,
    acceptCreatedDocument,
    isEpisodeScopeCurrent,
  });

  return {
    createDocument,
    isCreatingDocument,
    handleDuplicateDocument,
    duplicatingDocumentId,
    handleDeleteDocument,
    handleImportJson,
    handleImportWithAi,
  };
};
