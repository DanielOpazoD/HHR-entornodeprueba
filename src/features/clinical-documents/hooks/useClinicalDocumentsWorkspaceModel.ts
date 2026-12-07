import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';

import { useCallback, useMemo, useState } from 'react';

import { useAuth } from '@/context/AuthContext';
import { getActiveHospitalId } from '@/constants/firestorePaths';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import type {
  ClinicalDocumentSheetAnnexBinding,
  ClinicalDocumentSheetAttachmentsBinding,
  ClinicalDocumentSheetDocumentActions,
  ClinicalDocumentSheetIeehBinding,
  ClinicalDocumentSheetIndicationsCatalogBinding,
  ClinicalDocumentSheetSignatureBinding,
  ClinicalDocumentUploadPastedImage,
} from '@/features/clinical-documents/components/clinicalDocumentSheetShared';
import type { ClinicalDocumentsSidebarProps } from '@/features/clinical-documents/contracts/clinicalDocumentsSidebarContracts';
import { useClinicalDocumentIndicationsCatalog } from '@/features/clinical-documents/hooks/useClinicalDocumentIndicationsCatalog';
import { useClinicalAttachments } from '@/features/clinical-documents/hooks/useClinicalAttachments';
import { useClinicalDocumentWorkspaceBootstrap } from '@/features/clinical-documents/hooks/useClinicalDocumentWorkspaceBootstrap';
import { useClinicalDocumentWorkspaceDraft } from '@/features/clinical-documents/hooks/useClinicalDocumentWorkspaceDraft';
import { useClinicalDocumentWorkspaceDocumentActions } from '@/features/clinical-documents/hooks/useClinicalDocumentWorkspaceDocumentActions';
import { useClinicalDocumentWorkspaceExportActions } from '@/features/clinical-documents/hooks/useClinicalDocumentWorkspaceExportActions';
import { useClinicalDocumentSignatureProfile } from '@/features/clinical-documents/hooks/useClinicalDocumentSignatureProfile';
import { buildClinicalDocumentSignatureProfileFromDraft } from '@/features/clinical-documents/services/clinicalDocumentSignatureProfileService';
import {
  buildRestoreClinicalDocumentTemplateConfirmOptions,
  canApplyClinicalDocumentTemplateSelection,
  canDeleteClinicalDocumentFromWorkspace,
  mergeDraftIntoClinicalDocumentsSidebar,
  resolveClinicalDocumentsWorkspaceAccessState,
} from './clinicalDocumentsWorkspaceModelSupport';
import { useNotification } from '@/context/UIContext';

export interface ClinicalDocumentsWorkspaceChromeModel {
  isSaving: boolean;
  lastSavedAt?: string;
  hasLocalDraftChanges: boolean;
  flushPendingAutosave: () => void;
  onPrint: () => void;
  onRestoreTemplate: () => void;
}

export interface ClinicalDocumentsWorkspaceSheetModel {
  selectedDocument: ClinicalDocumentRecord | null;
  canEdit: boolean;
  chrome: ClinicalDocumentsWorkspaceChromeModel;
  documentActions: ClinicalDocumentSheetDocumentActions;
  indicationsCatalog: ClinicalDocumentSheetIndicationsCatalogBinding;
  attachments: ClinicalDocumentSheetAttachmentsBinding;
  annex: ClinicalDocumentSheetAnnexBinding;
  ieeh: ClinicalDocumentSheetIeehBinding;
  signature: ClinicalDocumentSheetSignatureBinding;
  onUploadPastedImage: ClinicalDocumentUploadPastedImage;
  onImagePasteRejected: (message: string) => void;
}

interface UseClinicalDocumentsWorkspaceModelParams {
  patient: ClinicalDocumentsWorkspacePatientContract;
  currentDateString: string;
  bedId: string;
  isActive: boolean;
}

interface ClinicalDocumentsWorkspaceModel {
  canRead: boolean;
  episodeKey: string;
  sidebarProps: ClinicalDocumentsSidebarProps;
  sheetModel: ClinicalDocumentsWorkspaceSheetModel;
}

export const useClinicalDocumentsWorkspaceModel = ({
  patient,
  currentDateString,
  bedId,
  isActive,
}: UseClinicalDocumentsWorkspaceModelParams): ClinicalDocumentsWorkspaceModel => {
  const { currentUser: user, role } = useAuth();
  const { success, warning, error: notifyError, info, confirm } = useNotification();
  const notifyPort = useMemo(
    () => ({ success, warning, error: notifyError, info, confirm }),
    [confirm, info, notifyError, success, warning]
  );
  const [isImportingWithAi, setIsImportingWithAi] = useState(false);

  const {
    canRead,
    canEdit,
    canDelete,
    canDeleteByRole,
    canMutateEpisode,
    readOnlyMessage,
    persistReason,
  } = useMemo(() => resolveClinicalDocumentsWorkspaceAccessState(patient, role), [patient, role]);
  const hospitalId = getActiveHospitalId();

  const {
    templates,
    selectedTemplateId,
    setSelectedTemplateId,
    documents,
    selectedDocumentId,
    setSelectedDocumentId,
    readStatus,
    retryDocuments,
    episode,
  } = useClinicalDocumentWorkspaceBootstrap({
    patient,
    currentDateString,
    bedId,
    isActive,
    canRead,
    hospitalId,
    role,
  });

  const {
    draft,
    hasLocalDraftChanges,
    setDraft,
    isSaving,
    lastSavedAt,
    lastPersistedSnapshotRef,
    flushPendingAutosave,
    patchPatientField,
    patchPatientFieldLabel,
    setPatientFieldVisibility,
    patchSection,
    patchSectionTitle,
    setSectionLayout,
    setSectionVisibility,
    moveSection,
    reorderSection,
    addSection,
    patchDocumentTitle,
    patchPatientInfoTitle,
    patchFooterLabel,
    patchDocumentMeta,
    restoreTemplateContent,
    addClinicalUpdate,
    patchAnnexContent,
    setAnnexIncludedInPrint,
    clearAnnexContent,
    patchIeehDraft,
    clearIeehDraft,
    patchUpdateDate,
    patchUpdateTime,
  } = useClinicalDocumentWorkspaceDraft({
    documents,
    selectedDocumentId,
    canEdit,
    isActive,
    hospitalId,
    role,
    persistReason,
    user,
  });
  const guardedSetSelectedDocumentId = useCallback(
    (nextDocumentId: string | null) => {
      flushPendingAutosave();
      setSelectedDocumentId(nextDocumentId);
    },
    [flushPendingAutosave, setSelectedDocumentId]
  );

  const { signatureProfile, saveSignatureProfile } = useClinicalDocumentSignatureProfile({
    user,
    isActive: isActive && canRead,
  });

  const selectedDocument = draft;
  const {
    attachments,
    patientAttachments,
    isLoadingAttachments,
    isLoadingPatientAttachments,
    episodeReadFailure,
    patientReadFailure,
    isUploadingAttachment,
    uploadStatusMessage,
    uploadAttachment,
    uploadPastedImage,
    deleteAttachment,
    renameAttachment,
    regenerateAttachmentAccess,
    suggestAttachmentName,
  } = useClinicalAttachments({
    selectedDocument,
    hospitalId,
    canEdit,
    user,
    role,
    notify: notifyPort,
  });
  const sidebarDocuments = useMemo(
    () => mergeDraftIntoClinicalDocumentsSidebar(documents, draft),
    [documents, draft]
  );
  const canDeleteDocument = useCallback(
    (document: (typeof sidebarDocuments)[number]) =>
      canDeleteClinicalDocumentFromWorkspace({
        document,
        canDeleteByRole,
        canMutateEpisode,
        role,
        user,
      }),
    [canDeleteByRole, canMutateEpisode, role, user]
  );

  const {
    indicationsCatalog,
    isSavingCustomIndication,
    customIndicationError,
    createTab,
    renameTab,
    deleteTab,
    addCustomIndication,
    updateIndication,
    deleteIndication,
    importCatalog,
  } = useClinicalDocumentIndicationsCatalog({
    user,
    isActive,
    canEdit,
  });

  const {
    createDocument,
    handleDeleteDocument,
    handleDuplicateDocument,
    handleImportJson,
    handleImportWithAi,
  } = useClinicalDocumentWorkspaceDocumentActions({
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
    notify: notifyPort,
    setSelectedDocumentId: guardedSetSelectedDocumentId,
    setDraft,
    lastPersistedSnapshotRef,
    signatureProfile,
  });

  const handleSaveSignatureProfile = useCallback(async () => {
    if (!draft || !user) {
      return;
    }

    try {
      await saveSignatureProfile(buildClinicalDocumentSignatureProfileFromDraft(user, draft));
      notifyPort.success(
        'Firma guardada',
        'Tu nombre y especialidad quedarán disponibles solo para tu cuenta.'
      );
    } catch (error) {
      notifyPort.error(
        'No se pudo guardar la firma',
        error instanceof Error
          ? error.message
          : 'Revisa nombre y especialidad e inténtalo de nuevo.'
      );
    }
  }, [draft, notifyPort, saveSignatureProfile, user]);

  const handleApplySignatureProfile = useCallback(() => {
    if (!signatureProfile) {
      return;
    }

    patchDocumentMeta({
      medico: signatureProfile.displayName,
      especialidad: signatureProfile.specialty,
    });
  }, [patchDocumentMeta, signatureProfile]);

  const handleImportWithAiProgress = useCallback(
    async (file: File) => {
      if (isImportingWithAi) {
        return;
      }

      setIsImportingWithAi(true);
      try {
        await handleImportWithAi(file);
      } finally {
        setIsImportingWithAi(false);
      }
    },
    [handleImportWithAi, isImportingWithAi]
  );

  const { handleExportJson, handlePrint, handlePrintAnnex } =
    useClinicalDocumentWorkspaceExportActions({
      selectedDocument,
      notify: notifyPort,
    });

  const scrollToAnnex = useCallback(() => {
    window.setTimeout(() => {
      document
        .querySelector('.clinical-document-annex-page')
        ?.scrollIntoView({ behavior: 'smooth' });
    }, 100);
  }, []);

  const handleToggleAnnex = useCallback(() => {
    if (!canEdit || !draft) return;
    if (draft.annexContent == null) {
      patchAnnexContent('<br>');
    }
    scrollToAnnex();
  }, [canEdit, draft, patchAnnexContent, scrollToAnnex]);

  const handleRestoreTemplate = useCallback(async () => {
    if (!canApplyClinicalDocumentTemplateSelection({ draft, canEdit })) return;
    const confirmed = await confirm(buildRestoreClinicalDocumentTemplateConfirmOptions());
    if (!confirmed) return;
    restoreTemplateContent();
    info(
      'Plantilla reestablecida',
      'El documento volvió a su estructura base y quedó listo para seguir editando.'
    );
  }, [canEdit, confirm, draft, info, restoreTemplateContent]);

  const handleCreateDocument = useCallback(() => void createDocument(), [createDocument]);
  const handleDuplicateDocumentCallback = useCallback(
    (document: ClinicalDocumentRecord) => void handleDuplicateDocument(document),
    [handleDuplicateDocument]
  );
  const handleDeleteDocumentCallback = useCallback(
    (document: ClinicalDocumentRecord) => void handleDeleteDocument(document),
    [handleDeleteDocument]
  );
  const handleImportJsonCallback = useCallback(
    (file: File) => void handleImportJson(file),
    [handleImportJson]
  );
  const handleImportWithAiCallback = useCallback(
    (file: File) => void handleImportWithAiProgress(file),
    [handleImportWithAiProgress]
  );
  const handleRestoreTemplateCallback = useCallback(
    () => void handleRestoreTemplate(),
    [handleRestoreTemplate]
  );
  const handleImagePasteRejected = useCallback(
    (message: string) => info('Imagen no insertada', message),
    [info]
  );
  const handleRestoreVersionSection = useCallback(
    (section: { sectionId: string; title: string; content: string }) => {
      patchSectionTitle(section.sectionId, section.title);
      patchSection(section.sectionId, section.content);
    },
    [patchSection, patchSectionTitle]
  );

  const sidebarProps = useMemo(
    () => ({
      canEdit,
      canDelete,
      canDeleteDocument,
      readOnlyMessage,
      patientName: patient.patientName,
      patientRut: patient.rut,
      templates,
      selectedTemplateId,
      onSelectTemplate: setSelectedTemplateId,
      onCreateDocument: handleCreateDocument,
      documents: sidebarDocuments,
      readStatus,
      retryDocuments,
      selectedDocumentId,
      onSelectDocument: guardedSetSelectedDocumentId,
      onDuplicateDocument: handleDuplicateDocumentCallback,
      onDeleteDocument: handleDeleteDocumentCallback,
      onExportJson: handleExportJson,
      onImportJson: handleImportJsonCallback,
      onImportWithAi: handleImportWithAiCallback,
      isImportingWithAi,
      onAddClinicalUpdate: canEdit ? addClinicalUpdate : undefined,
      onToggleAnnex: canEdit ? handleToggleAnnex : undefined,
      hasAnnex: draft?.annexContent != null,
      onRestoreVersionSection: canEdit && draft ? handleRestoreVersionSection : undefined,
    }),
    [
      addClinicalUpdate,
      canDelete,
      canDeleteDocument,
      canEdit,
      draft,
      guardedSetSelectedDocumentId,
      handleCreateDocument,
      handleDeleteDocumentCallback,
      handleDuplicateDocumentCallback,
      handleExportJson,
      handleImportJsonCallback,
      handleImportWithAiCallback,
      handleRestoreVersionSection,
      handleToggleAnnex,
      isImportingWithAi,
      patient.patientName,
      patient.rut,
      readOnlyMessage,
      readStatus,
      retryDocuments,
      selectedDocumentId,
      selectedTemplateId,
      setSelectedTemplateId,
      sidebarDocuments,
      templates,
    ]
  );

  const sheetModel = useMemo(
    () => ({
      selectedDocument,
      canEdit,
      chrome: {
        isSaving,
        lastSavedAt,
        hasLocalDraftChanges,
        flushPendingAutosave,
        onPrint: handlePrint,
        onRestoreTemplate: handleRestoreTemplateCallback,
      },
      documentActions: {
        patchDocumentTitle,
        patchPatientInfoTitle,
        patchPatientField,
        patchPatientFieldLabel,
        setPatientFieldVisibility,
        patchSectionTitle,
        patchSection,
        setSectionLayout,
        setSectionVisibility,
        moveSection,
        reorderSection,
        addSection,
        patchFooterLabel,
        patchDocumentMeta,
        patchUpdateDate,
        patchUpdateTime,
      },
      indicationsCatalog: {
        catalog: indicationsCatalog,
        isSavingCustomIndication,
        customIndicationError,
        onCreateTab: createTab,
        onRenameTab: renameTab,
        onDeleteTab: deleteTab,
        onAddCustomIndication: addCustomIndication,
        onUpdateIndication: updateIndication,
        onDeleteIndication: deleteIndication,
        onImportCatalog: importCatalog,
      },
      attachments: {
        items: attachments,
        patientItems: patientAttachments,
        isLoading: isLoadingAttachments,
        isLoadingPatient: isLoadingPatientAttachments,
        episodeReadFailure,
        patientReadFailure,
        isUploading: isUploadingAttachment,
        uploadStatusMessage,
        onUpload: uploadAttachment,
        onDelete: deleteAttachment,
        onRename: renameAttachment,
        onRegenerateAccess: regenerateAttachmentAccess,
        onSuggestName: suggestAttachmentName,
      },
      annex: {
        onPatchContent: patchAnnexContent,
        onSetIncludedInPrint: setAnnexIncludedInPrint,
        onClear: clearAnnexContent,
        onPrint: handlePrintAnnex,
      },
      ieeh: {
        onPatchDraft: patchIeehDraft,
        onClearDraft: clearIeehDraft,
        workspacePatient: patient,
      },
      signature: {
        profile: signatureProfile,
        onSave: handleSaveSignatureProfile,
        onApply: handleApplySignatureProfile,
      },
      onUploadPastedImage: uploadPastedImage,
      onImagePasteRejected: handleImagePasteRejected,
    }),
    [
      addCustomIndication,
      addSection,
      attachments,
      canEdit,
      clearAnnexContent,
      clearIeehDraft,
      createTab,
      customIndicationError,
      deleteAttachment,
      deleteIndication,
      deleteTab,
      episodeReadFailure,
      flushPendingAutosave,
      handleApplySignatureProfile,
      handleImagePasteRejected,
      handlePrint,
      handlePrintAnnex,
      handleRestoreTemplateCallback,
      handleSaveSignatureProfile,
      hasLocalDraftChanges,
      importCatalog,
      indicationsCatalog,
      isLoadingAttachments,
      isLoadingPatientAttachments,
      isSaving,
      isSavingCustomIndication,
      isUploadingAttachment,
      lastSavedAt,
      moveSection,
      patchAnnexContent,
      patchDocumentMeta,
      patchDocumentTitle,
      patchFooterLabel,
      patchIeehDraft,
      patchPatientField,
      patchPatientFieldLabel,
      patchPatientInfoTitle,
      patchSection,
      patchSectionTitle,
      patchUpdateDate,
      patchUpdateTime,
      patient,
      patientAttachments,
      patientReadFailure,
      regenerateAttachmentAccess,
      renameAttachment,
      renameTab,
      reorderSection,
      selectedDocument,
      setAnnexIncludedInPrint,
      setPatientFieldVisibility,
      setSectionLayout,
      setSectionVisibility,
      signatureProfile,
      suggestAttachmentName,
      updateIndication,
      uploadAttachment,
      uploadPastedImage,
      uploadStatusMessage,
    ]
  );

  return {
    canRead,
    episodeKey: episode.episodeKey,
    sidebarProps,
    sheetModel,
  };
};
