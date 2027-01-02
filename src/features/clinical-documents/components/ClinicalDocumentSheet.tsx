import React from 'react';
import { Eye, Lock, Trash2 } from 'lucide-react';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { CLINICAL_TIME_ZONE } from '@/utils/clinicalTimeZone';

import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import {
  getClinicalDocumentPatientFieldGridClass,
  getClinicalDocumentPatientFieldLabel,
} from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import { ClinicalDocumentFooterSection } from '@/features/clinical-documents/components/ClinicalDocumentFooterSection';
import { CLINICAL_DOCUMENT_BRANDING } from '@/features/clinical-documents/domain/branding';
import { ClinicalDocumentSectionList } from '@/features/clinical-documents/components/ClinicalDocumentSectionList';
import { InlineEditableTitle } from '@/features/clinical-documents/components/InlineEditableTitle';
import { ClinicalDocumentAnnexPage } from '@/features/clinical-documents/components/ClinicalDocumentAnnexPage';
import { ClinicalAttachmentsPanel } from '@/features/clinical-documents/components/ClinicalAttachmentsPanel';
import type { ClinicalDocumentSheetProps } from '@/features/clinical-documents/components/clinicalDocumentSheetShared';

interface ClinicalDocumentLockBannerProps {
  isLocked: boolean;
  lockedReason?: ClinicalDocumentRecord['lockedReason'];
  lockedAt?: ClinicalDocumentRecord['lockedAt'];
}

const formatLockedDate = (lockedAt: string | undefined): string | null => {
  if (!lockedAt) return null;
  try {
    const date = new Date(lockedAt);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString('es-CL', {
      timeZone: CLINICAL_TIME_ZONE,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
  } catch {
    return null;
  }
};

const buildLockMessage = (
  reason: ClinicalDocumentLockBannerProps['lockedReason'],
  lockedAtLabel: string | null
): string => {
  const baseMessage =
    reason === 'episode_closed'
      ? 'Este documento quedó bloqueado al cerrarse la hospitalización del paciente'
      : 'Este documento está bloqueado para edición';
  if (!lockedAtLabel) return `${baseMessage}.`;
  return `${baseMessage} el ${lockedAtLabel}.`;
};

export const ClinicalDocumentLockBanner: React.FC<ClinicalDocumentLockBannerProps> = ({
  isLocked,
  lockedReason,
  lockedAt,
}) => {
  if (!isLocked) return null;

  const lockedAtLabel = formatLockedDate(lockedAt);
  const message = buildLockMessage(lockedReason, lockedAtLabel);

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="clinical-document-lock-banner"
      className="mx-auto flex max-w-6xl items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12px] text-amber-900"
    >
      <Lock size={16} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
      <div className="flex flex-col gap-0.5">
        <span className="font-semibold uppercase tracking-wide text-[10px] text-amber-800">
          Documento bloqueado
        </span>
        <span>{message}</span>
        <span className="text-amber-700">
          Si necesitas registrar información nueva, crea una addenda en un documento aparte.
        </span>
      </div>
    </div>
  );
};

interface ClinicalDocumentPatientInfoSectionProps {
  document: ClinicalDocumentRecord;
  visiblePatientFields: ClinicalDocumentRecord['patientFields'];
  canEdit: boolean;
  activeTitleTarget: string | null;
  onSetActiveTitleTarget: React.Dispatch<React.SetStateAction<string | null>>;
  onPatchPatientInfoTitle: (title: string) => void;
  onPatchPatientFieldLabel: (fieldId: string, label: string) => void;
  onPatchPatientField: (fieldId: string, value: string) => void;
  onSetPatientFieldVisibility: (fieldId: string, visible: boolean) => void;
}

export const ClinicalDocumentPatientInfoSection: React.FC<
  ClinicalDocumentPatientInfoSectionProps
> = ({
  document,
  visiblePatientFields,
  canEdit,
  activeTitleTarget,
  onSetActiveTitleTarget,
  onPatchPatientInfoTitle,
  onPatchPatientFieldLabel,
  onPatchPatientField,
  onSetPatientFieldVisibility,
}) => (
  <div className="mb-3">
    <InlineEditableTitle
      value={document.patientInfoTitle}
      onChange={onPatchPatientInfoTitle}
      onActivate={() => onSetActiveTitleTarget('patient-info-title')}
      onDeactivate={() =>
        onSetActiveTitleTarget(current => (current === 'patient-info-title' ? null : current))
      }
      disabled={!canEdit || document.isLocked}
      className="clinical-document-section-title clinical-document-patient-info-title"
    />
    <div className="clinical-document-patient-grid">
      {visiblePatientFields.map(field => (
        <div key={field.id} className={getClinicalDocumentPatientFieldGridClass(field.id)}>
          <span className="clinical-document-field-label-row">
            <InlineEditableTitle
              value={getClinicalDocumentPatientFieldLabel(field, document.documentType)}
              onChange={label => onPatchPatientFieldLabel(field.id, label)}
              onActivate={() => onSetActiveTitleTarget(`field:${field.id}`)}
              onDeactivate={() =>
                onSetActiveTitleTarget(current =>
                  current === `field:${field.id}` ? null : current
                )
              }
              disabled={!canEdit || document.isLocked}
              className="clinical-document-patient-label"
            />
            {canEdit && !document.isLocked && activeTitleTarget === `field:${field.id}` && (
              <button
                type="button"
                className="clinical-document-inline-action clinical-document-inline-action--danger"
                onMouseDown={event => event.preventDefault()}
                onClick={() => onSetPatientFieldVisibility(field.id, false)}
                aria-label={`Eliminar campo ${field.label}`}
                title="Eliminar campo"
              >
                <Trash2 size={12} />
              </button>
            )}
          </span>
          <input
            type={field.type}
            value={field.value}
            onChange={event => onPatchPatientField(field.id, event.target.value)}
            readOnly={!canEdit || field.readonly || document.isLocked}
            className="clinical-document-input"
          />
        </div>
      ))}
    </div>
  </div>
);

export const ClinicalDocumentSheet: React.FC<ClinicalDocumentSheetProps> = ({
  selectedDocument,
  canEdit,
  toolbar,
  documentActions,
  editorState,
  indications,
  attachments,
  annex,
  signature,
}) => {
  if (!selectedDocument) {
    return (
      <div className="mx-auto mt-12 max-w-sm text-center text-xs text-slate-500">
        Selecciona o crea un documento clínico para comenzar.
      </div>
    );
  }

  const visiblePatientFields = selectedDocument.patientFields.filter(
    field => field.visible !== false
  );
  const hiddenPatientFields = selectedDocument.patientFields.filter(
    field => field.visible === false
  );
  const visibleSections = selectedDocument.sections
    .filter(section => section.visible !== false)
    .sort((left, right) => left.order - right.order);
  const hiddenSections = selectedDocument.sections.filter(
    section => section.visible === false && section.kind !== 'clinical-update'
  );

  return (
    <div className="mx-auto max-w-6xl space-y-3">
      {toolbar}

      <ClinicalDocumentLockBanner
        isLocked={selectedDocument.isLocked}
        lockedReason={selectedDocument.lockedReason}
        lockedAt={selectedDocument.lockedAt}
      />

      <div
        key={selectedDocument.id}
        id="clinical-document-sheet"
        className="clinical-document-sheet"
      >
        <div className="clinical-document-sheet-header">
          <img
            src={CLINICAL_DOCUMENT_BRANDING.leftLogoUrl}
            alt="Logo institucional izquierdo"
            className="clinical-document-sheet-logo"
          />
          <div className="clinical-document-title-wrap">
            <InlineEditableTitle
              value={selectedDocument.title}
              onChange={documentActions.patchDocumentTitle}
              disabled={!canEdit || selectedDocument.isLocked}
              className="clinical-document-title"
            />
          </div>
          <img
            src={CLINICAL_DOCUMENT_BRANDING.rightLogoUrl}
            alt="Logo institucional derecho"
            className="clinical-document-sheet-logo justify-self-end"
          />
        </div>

        {(hiddenPatientFields.length > 0 || hiddenSections.length > 0) && (
          <div className="clinical-document-restore-panel">
            {hiddenPatientFields.map(field => (
              <button
                key={field.id}
                type="button"
                className="clinical-document-restore-chip"
                onClick={() => documentActions.setPatientFieldVisibility(field.id, true)}
                disabled={!canEdit || selectedDocument.isLocked}
              >
                <Eye size={12} />
                Restaurar campo: {field.label || field.id}
              </button>
            ))}
            {hiddenSections.map(section => (
              <button
                key={section.id}
                type="button"
                className="clinical-document-restore-chip"
                onClick={() => documentActions.setSectionVisibility(section.id, true)}
                disabled={!canEdit || selectedDocument.isLocked}
              >
                <Eye size={12} />
                Restaurar sección: {section.title || section.id}
              </button>
            ))}
          </div>
        )}

        <ClinicalDocumentPatientInfoSection
          document={selectedDocument}
          visiblePatientFields={visiblePatientFields}
          canEdit={canEdit}
          activeTitleTarget={editorState.activeTitleTarget}
          onSetActiveTitleTarget={editorState.onSetActiveTitleTarget}
          onPatchPatientInfoTitle={documentActions.patchPatientInfoTitle}
          onPatchPatientFieldLabel={documentActions.patchPatientFieldLabel}
          onPatchPatientField={documentActions.patchPatientField}
          onSetPatientFieldVisibility={documentActions.setPatientFieldVisibility}
        />

        <ClinicalDocumentSectionList
          document={selectedDocument}
          visibleSections={visibleSections}
          canEdit={canEdit}
          sectionActions={documentActions}
          editorState={editorState}
          indications={indications}
        />

        <ClinicalDocumentFooterSection
          document={selectedDocument}
          canEdit={canEdit}
          onPatchFooterLabel={documentActions.patchFooterLabel}
          onPatchDocumentMeta={documentActions.patchDocumentMeta}
          signatureProfile={signature?.profile}
          onSaveSignatureProfile={signature?.onSave}
          onApplySignatureProfile={signature?.onApply}
          onClearActiveTitleTarget={() => editorState.onSetActiveTitleTarget(null)}
        />

        {/* Annex page (printed as next page via CSS page-break) */}
        {selectedDocument.annexContent != null && (
          <ClinicalDocumentAnnexPage
            content={selectedDocument.annexContent}
            canEdit={canEdit}
            isLocked={selectedDocument.isLocked}
            patientName={selectedDocument.patientName}
            currentDateLabel={formatDateDDMMYYYY(getTodayISO())}
            includedInGlobalPrint={selectedDocument.annexIncludedInPrint ?? true}
            isEditorActive={editorState.activeEditorSectionId === 'annexes'}
            onChange={annex.onPatchContent}
            onToggleIncludedInGlobalPrint={annex.onSetIncludedInPrint}
            onPrintAnnex={annex.onPrint}
            onClear={annex.onClear}
            onEditorActivate={editorState.onEditorActivate}
            onEditorDeactivate={editorState.onEditorDeactivate}
            onUploadPastedImage={editorState.onUploadPastedImage}
            onImagePasteRejected={editorState.onImagePasteRejected}
          />
        )}
      </div>

      <ClinicalAttachmentsPanel
        canEdit={canEdit && !selectedDocument.isLocked}
        currentDocumentId={selectedDocument.id}
        currentEpisodeKey={selectedDocument.episodeKey}
        attachments={attachments.items}
        patientAttachments={attachments.patientItems}
        isLoading={attachments.isLoading}
        isLoadingPatientAttachments={attachments.isLoadingPatient}
        episodeReadFailure={attachments.episodeReadFailure}
        patientReadFailure={attachments.patientReadFailure}
        isUploading={attachments.isUploading}
        uploadStatusMessage={attachments.uploadStatusMessage}
        onUploadAttachment={attachments.onUpload}
        onDeleteAttachment={attachments.onDelete}
        onRenameAttachment={attachments.onRename}
        onRegenerateAttachmentAccess={attachments.onRegenerateAccess}
        onSuggestAttachmentName={attachments.onSuggestName}
      />
    </div>
  );
};
