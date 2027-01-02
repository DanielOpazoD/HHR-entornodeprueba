import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';

import { useCallback, useEffect, useMemo, useState } from 'react';

import type {
  ClinicalDocumentRecord,
  ClinicalDocumentTemplate,
} from '@/domain/clinical-documents/entities';
import { doesClinicalDocumentMatchPatientIdentity } from '@/domain/clinical-episode/clinicalEpisode';
import { listActiveClinicalDocumentTemplates } from '@/features/clinical-documents/controllers/clinicalDocumentTemplateController';
import { buildClinicalDocumentEpisodeContext } from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeController';
import { subscribeClinicalDocumentsByEpisodeKeys } from '@/features/clinical-documents/services/clinicalDocumentUseCases';

export const resolveSelectedClinicalTemplateId = (
  templates: ClinicalDocumentTemplate[],
  selectedTemplateId: string
): string => {
  if (templates.some(template => template.id === selectedTemplateId)) {
    return selectedTemplateId;
  }

  return templates[0]?.id || 'epicrisis';
};

export const filterClinicalDocumentsForCurrentEpisode = ({
  documents,
  currentEpisodeKey,
  currentPatientRut,
}: {
  documents: ClinicalDocumentRecord[];
  currentEpisodeKey: string;
  currentPatientRut?: string;
}): ClinicalDocumentRecord[] =>
  documents.filter(
    document =>
      document.status !== 'archived' &&
      document.episodeKey === currentEpisodeKey &&
      doesClinicalDocumentMatchPatientIdentity(document, currentPatientRut)
  );

export const resolveNextSelectedClinicalDocumentId = (
  documents: ClinicalDocumentRecord[],
  previousSelectedDocumentId: string | null
): string | null => {
  if (!previousSelectedDocumentId) {
    return documents[0]?.id || null;
  }

  return documents.some(document => document.id === previousSelectedDocumentId)
    ? previousSelectedDocumentId
    : documents[0]?.id || null;
};

const EMPTY_DOCUMENTS: ClinicalDocumentRecord[] = [];
const INITIAL_READ_CONFIRMATION_TIMEOUT_MS = 10_000;

interface UseClinicalDocumentWorkspaceBootstrapParams {
  patient: ClinicalDocumentsWorkspacePatientContract;
  currentDateString: string;
  bedId: string;
  isActive: boolean;
  canRead: boolean;
  hospitalId: string;
  role: string;
  remoteSyncStatus?: string;
  initialDocumentId?: string | null;
}

export interface ClinicalDocumentWorkspaceBootstrapState {
  templates: ClinicalDocumentTemplate[];
  selectedTemplateId: string;
  setSelectedTemplateId: React.Dispatch<React.SetStateAction<string>>;
  documents: ClinicalDocumentRecord[];
  readStatus: 'loading' | 'ready' | 'error';
  retryDocuments: () => void;
  selectedDocumentId: string | null;
  setSelectedDocumentId: React.Dispatch<React.SetStateAction<string | null>>;
  episode: ReturnType<typeof buildClinicalDocumentEpisodeContext>;
}

export const useClinicalDocumentWorkspaceBootstrap = ({
  patient,
  currentDateString,
  bedId,
  isActive,
  canRead,
  hospitalId,
  remoteSyncStatus,
  initialDocumentId,
}: UseClinicalDocumentWorkspaceBootstrapParams): ClinicalDocumentWorkspaceBootstrapState => {
  const templates = useMemo(() => listActiveClinicalDocumentTemplates(), []);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('epicrisis');
  const [documentsState, setDocumentsState] = useState<{
    episodeKey: string;
    documents: ClinicalDocumentRecord[];
    status: ClinicalDocumentWorkspaceBootstrapState['readStatus'];
  }>({ episodeKey: '', documents: [], status: 'loading' });
  const [readAttempt, setReadAttempt] = useState(0);
  const [selectedDocumentState, setSelectedDocumentState] = useState<{
    episodeKey: string;
    id: string | null;
  }>({ episodeKey: '', id: null });

  const episode = useMemo(
    () => buildClinicalDocumentEpisodeContext(patient, currentDateString, bedId),
    [bedId, currentDateString, patient]
  );
  const episodeKeys = useMemo(() => [episode.episodeKey], [episode.episodeKey]);

  const resolvedSelectedTemplateId = useMemo(() => {
    return resolveSelectedClinicalTemplateId(templates, selectedTemplateId);
  }, [selectedTemplateId, templates]);

  const readKey = JSON.stringify([hospitalId, episode.episodeKey]);
  const currentRead = canRead && documentsState.episodeKey === readKey;
  const documents = currentRead ? documentsState.documents : EMPTY_DOCUMENTS;
  const readStatus = currentRead ? documentsState.status : 'loading';
  const retryDocuments = () => {
    setDocumentsState(previous => ({ ...previous, status: 'loading' }));
    setReadAttempt(previous => previous + 1);
  };
  const selectedDocumentId =
    selectedDocumentState.episodeKey === episode.episodeKey ? selectedDocumentState.id : null;

  const setSelectedDocumentId = useCallback<React.Dispatch<React.SetStateAction<string | null>>>(
    value => {
      setSelectedDocumentState(previousState => {
        const previousId =
          previousState.episodeKey === episode.episodeKey ? previousState.id : null;
        const nextId = typeof value === 'function' ? value(previousId) : value;
        return { episodeKey: episode.episodeKey, id: nextId };
      });
    },
    [episode.episodeKey]
  );

  useEffect(() => {
    if (!isActive || !canRead) {
      return;
    }

    let active = true;
    let hasConfirmedSnapshot = false;
    let confirmationTimer: ReturnType<typeof setTimeout> | null = null;
    const clearConfirmationTimer = () => {
      if (confirmationTimer !== null) {
        clearTimeout(confirmationTimer);
        confirmationTimer = null;
      }
    };

    const armConfirmationTimer = () => {
      clearConfirmationTimer();
      confirmationTimer = setTimeout(() => {
        if (!active || hasConfirmedSnapshot) return;
        setDocumentsState(previous =>
          previous.episodeKey === readKey && previous.status === 'ready'
            ? previous
            : {
                episodeKey: readKey,
                status: 'error',
                documents: previous.episodeKey === readKey ? previous.documents : EMPTY_DOCUMENTS,
              }
        );
      }, INITIAL_READ_CONFIRMATION_TIMEOUT_MS);
    };

    const handleReadError = (error: unknown) => {
      if (!active) return;
      clearConfirmationTimer();
      const restricted =
        Boolean(error && typeof error === 'object' && 'code' in error) &&
        ((error as { code?: unknown }).code === 'permission-denied' ||
          (error as { code?: unknown }).code === 'unauthenticated');
      setDocumentsState(previous => ({
        episodeKey: readKey,
        status: 'error',
        documents: !restricted && previous.episodeKey === readKey ? previous.documents : [],
      }));
      if (restricted) setSelectedDocumentState({ episodeKey: episode.episodeKey, id: null });
    };

    armConfirmationTimer();

    let unsubscribe: (() => void) | null = null;
    try {
      unsubscribe = subscribeClinicalDocumentsByEpisodeKeys(
        episodeKeys,
        (docs, confirmed = true) => {
          if (!active) return;
          if (confirmed) {
            hasConfirmedSnapshot = true;
            clearConfirmationTimer();
          }
          const currentEpisodeDocuments = filterClinicalDocumentsForCurrentEpisode({
            documents: docs,
            currentEpisodeKey: episode.episodeKey,
            currentPatientRut: patient.rut,
          });
          if (!confirmed && currentEpisodeDocuments.length === 0) {
            hasConfirmedSnapshot = false;
            armConfirmationTimer();
            setDocumentsState(previous =>
              previous.episodeKey === readKey
                ? { ...previous, status: 'loading' }
                : { episodeKey: readKey, documents: EMPTY_DOCUMENTS, status: 'loading' }
            );
            return;
          }
          setDocumentsState(previous => {
            const alreadyReady = previous.episodeKey === readKey && previous.status === 'ready';
            return {
              episodeKey: readKey,
              status: confirmed || alreadyReady ? 'ready' : 'loading',
              documents: currentEpisodeDocuments,
            };
          });
          setSelectedDocumentState(previousState => {
            const previousId =
              previousState.episodeKey === episode.episodeKey
                ? previousState.id
                : (initialDocumentId ?? null);
            return {
              episodeKey: episode.episodeKey,
              id: resolveNextSelectedClinicalDocumentId(currentEpisodeDocuments, previousId),
            };
          });
        },
        hospitalId,
        {
          onError: handleReadError,
        }
      );
    } catch (error) {
      handleReadError(error);
    }

    return () => {
      active = false;
      clearConfirmationTimer();
      unsubscribe?.();
    };
  }, [
    canRead,
    episode.episodeKey,
    episodeKeys,
    hospitalId,
    initialDocumentId,
    isActive,
    patient.rut,
    readAttempt,
    readKey,
    remoteSyncStatus,
  ]);

  return {
    templates,
    selectedTemplateId: resolvedSelectedTemplateId,
    setSelectedTemplateId,
    documents,
    readStatus,
    retryDocuments,
    selectedDocumentId,
    setSelectedDocumentId,
    episode,
  };
};
