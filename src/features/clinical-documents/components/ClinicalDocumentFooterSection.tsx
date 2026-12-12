import React, { Suspense, useState } from 'react';
import {
  EyeOff,
  FileSignature,
  Move,
  PenLine,
  RotateCcw,
  Save,
  Stamp,
  UserRoundCheck,
} from 'lucide-react';

import { DraggableInlineSignatureItem } from '@/components/shared/DraggableInlineSignatureItem';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useCurrentSignatureUid } from '@/hooks/useUserSignatureImage';
import { useDocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import type { InlineSignatureTransform } from '@/utils/signaturePlacementUtils';
import { InlineEditableTitle } from '@/features/clinical-documents/components/InlineEditableTitle';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import type { ClinicalDocumentSignatureProfile } from '@/features/clinical-documents/services/clinicalDocumentSignatureProfileService';

const UserSignatureDialog = lazyWithRetry(() => import('@/components/layout/UserSignatureDialog'));

interface ClinicalDocumentFooterSectionProps {
  document: ClinicalDocumentRecord;
  canEdit: boolean;
  onPatchFooterLabel: (kind: 'medico' | 'especialidad', title: string) => void;
  onPatchDocumentMeta: (
    patch: Partial<
      Pick<ClinicalDocumentRecord, 'medico' | 'especialidad' | 'includePatientSignature'>
    >
  ) => void;
  signatureProfile?: ClinicalDocumentSignatureProfile | null;
  onSaveSignatureProfile?: () => void;
  onApplySignatureProfile?: () => void;
  onClearActiveTitleTarget: () => void;
}

const DEFAULT_DOC_SIGNATURE_TRANSFORM: InlineSignatureTransform = { x: 0, y: 0, height: 48 };
const DEFAULT_DOC_STAMP_TRANSFORM: InlineSignatureTransform = { x: 0, y: 0, height: 56 };

const DOCUMENT_TYPES_WITH_PATIENT_SIGNATURE = new Set<ClinicalDocumentRecord['documentType']>([
  'epicrisis',
  'epicrisis_traslado',
]);

export const ClinicalDocumentFooterSection: React.FC<ClinicalDocumentFooterSectionProps> = ({
  document,
  canEdit,
  onPatchFooterLabel,
  onPatchDocumentMeta,
  signatureProfile,
  onSaveSignatureProfile,
  onApplySignatureProfile,
  onClearActiveTitleTarget,
}) => {
  const includePatientSignature = document.includePatientSignature ?? true;
  const canChangePatientSignature = canEdit && !document.isLocked;
  const showsPatientSignatureControl = DOCUMENT_TYPES_WITH_PATIENT_SIGNATURE.has(
    document.documentType
  );
  const signatureToggleLabel = includePatientSignature
    ? 'Firma visible paciente/familiar'
    : 'Firma oculta paciente/familiar';
  const signatureToggleActionLabel = includePatientSignature
    ? 'Ocultar firma paciente/familiar'
    : 'Mostrar firma paciente/familiar';
  const signatureToggleClassName = [
    'clinical-document-print-control inline-flex h-6 items-center gap-1 rounded-md border px-2 text-[9px] font-medium transition-colors print:hidden disabled:cursor-not-allowed disabled:opacity-50',
    includePatientSignature
      ? 'border-slate-200 bg-white/70 text-slate-400 hover:border-slate-300 hover:text-slate-600'
      : 'border-amber-200 bg-amber-50/80 text-amber-700 hover:border-amber-300 hover:text-amber-800',
  ].join(' ');
  const canUseSpecialistSignatureControls =
    canEdit && !document.isLocked && Boolean(onSaveSignatureProfile);
  const canApplySignatureProfile =
    canUseSpecialistSignatureControls &&
    Boolean(signatureProfile) &&
    (signatureProfile?.displayName !== document.medico ||
      signatureProfile?.specialty !== document.especialidad);
  const specialistSignatureButtonClassName =
    'clinical-document-print-control inline-flex h-5 items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white/70 px-1.5 text-[8px] font-medium text-slate-500 transition-colors hover:border-slate-300 hover:text-slate-700 print:hidden disabled:cursor-not-allowed disabled:opacity-50';
  const saveSignatureButtonClassName =
    'clinical-document-print-control inline-flex h-5 w-5 items-center justify-center rounded-md border border-slate-200 bg-white/70 text-slate-500 transition-colors hover:border-slate-300 hover:text-slate-700 print:hidden disabled:cursor-not-allowed disabled:opacity-50';

  const signatureUid = useCurrentSignatureUid();
  const canAttachVisualSignature = canEdit && !document.isLocked;
  const isOwnAuthoredDocument = Boolean(
    signatureUid && document.audit?.createdBy?.uid === signatureUid
  );
  const signing = useDocumentSignatureSelection(canAttachVisualSignature ? signatureUid : null, {
    defaultInclude: isOwnAuthoredDocument,
    scopeKey: document.id,
  });
  const [signatureDialogOpen, setSignatureDialogOpen] = useState(false);
  const [signatureTransform, setSignatureTransform] = useState<InlineSignatureTransform>(
    DEFAULT_DOC_SIGNATURE_TRANSFORM
  );
  const [stampTransform, setStampTransform] = useState<InlineSignatureTransform>(
    DEFAULT_DOC_STAMP_TRANSFORM
  );
  const hasCustomTransform =
    signatureTransform.x !== DEFAULT_DOC_SIGNATURE_TRANSFORM.x ||
    signatureTransform.y !== DEFAULT_DOC_SIGNATURE_TRANSFORM.y ||
    signatureTransform.height !== DEFAULT_DOC_SIGNATURE_TRANSFORM.height ||
    stampTransform.x !== DEFAULT_DOC_STAMP_TRANSFORM.x ||
    stampTransform.y !== DEFAULT_DOC_STAMP_TRANSFORM.y ||
    stampTransform.height !== DEFAULT_DOC_STAMP_TRANSFORM.height;

  return (
    <div className="clinical-document-footer">
      {canAttachVisualSignature && (signing.signature.url || signing.stamp.url || signatureUid) && (
        <div className="col-span-full mb-1 flex flex-col gap-1.5">
          {(signing.signature.url || signing.stamp.url) && (
            <div
              data-testid="clinical-document-visual-signature"
              className="flex min-h-[48px] items-end gap-4 pb-1"
            >
              {signing.signature.url && (
                <DraggableInlineSignatureItem
                  kind="signature"
                  imageUrl={signing.signature.url}
                  alt="Firma del profesional"
                  label="Firma"
                  transform={signatureTransform}
                  onChange={setSignatureTransform}
                  bounds={{
                    minX: -40,
                    maxX: 420,
                    minY: -80,
                    maxY: 80,
                    minHeight: 20,
                    maxHeight: 130,
                  }}
                />
              )}
              {signing.stamp.url && (
                <DraggableInlineSignatureItem
                  kind="stamp"
                  imageUrl={signing.stamp.url}
                  alt="Timbre del profesional"
                  label="Timbre"
                  transform={stampTransform}
                  onChange={setStampTransform}
                  bounds={{
                    minX: -140,
                    maxX: 420,
                    minY: -80,
                    maxY: 80,
                    minHeight: 24,
                    maxHeight: 140,
                  }}
                />
              )}
            </div>
          )}
          {(signing.signature.failed || signing.stamp.failed) && (
            <div
              role="alert"
              className="clinical-document-print-control flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50/90 px-2 py-1 text-[10px] text-amber-800 print:hidden"
            >
              <span>No se pudo cargar su firma o timbre guardado.</span>
              <button
                type="button"
                onClick={() => {
                  if (signing.signature.failed) signing.signature.retry();
                  if (signing.stamp.failed) signing.stamp.retry();
                }}
                className="rounded border border-amber-300 bg-white px-1.5 py-0.5 font-semibold text-amber-800 hover:bg-amber-100"
              >
                Reintentar
              </button>
            </div>
          )}
          {signatureUid && (
            <div className="clinical-document-print-control flex flex-wrap items-center gap-2 print:hidden">
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white/80 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={signing.signature.include}
                  onChange={event => signing.signature.setInclude(event.target.checked)}
                  className="h-3 w-3 rounded border-slate-300 accent-teal-700"
                />
                <PenLine size={10} />
                <span>Incluir firma</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-200 bg-white/80 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={signing.stamp.include}
                  onChange={event => signing.stamp.setInclude(event.target.checked)}
                  className="h-3 w-3 rounded border-slate-300 accent-teal-700"
                />
                <Stamp size={10} />
                <span>Incluir timbre</span>
              </label>
              {signing.hasAnyAsset && (
                <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                  <Move size={10} />
                  Arrastra para mover/redimensionar
                </span>
              )}
              {hasCustomTransform && (
                <button
                  type="button"
                  onClick={() => {
                    setSignatureTransform(DEFAULT_DOC_SIGNATURE_TRANSFORM);
                    setStampTransform(DEFAULT_DOC_STAMP_TRANSFORM);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-slate-600 transition-colors hover:border-teal-300 hover:text-teal-700"
                >
                  <RotateCcw size={10} />
                  Restablecer
                </button>
              )}
              <button
                type="button"
                onClick={() => setSignatureDialogOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white/80 px-2 py-0.5 text-[10px] font-semibold text-teal-700 transition-colors hover:border-teal-300 hover:bg-teal-50"
              >
                Configurar firma/timbre
              </button>
            </div>
          )}
          {signatureDialogOpen && signatureUid && (
            <Suspense fallback={null}>
              <UserSignatureDialog
                key={signatureUid}
                uid={signatureUid}
                onClose={() => setSignatureDialogOpen(false)}
              />
            </Suspense>
          )}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <div className="flex min-h-6 flex-nowrap items-center gap-1.5 overflow-visible">
          <InlineEditableTitle
            value={document.footerMedicoLabel}
            onChange={title => onPatchFooterLabel('medico', title)}
            onDeactivate={onClearActiveTitleTarget}
            disabled={!canEdit || document.isLocked}
            className="clinical-document-section-title clinical-document-footer-title"
          />
          {canUseSpecialistSignatureControls ? (
            <div className="flex flex-nowrap items-center gap-1.5 print:hidden">
              <button
                type="button"
                aria-label="Guardar mi firma"
                title="Guardar nombre y especialidad como mi firma clínica"
                onClick={onSaveSignatureProfile}
                className={saveSignatureButtonClassName}
              >
                <Save size={10} />
              </button>
              {signatureProfile ? (
                <button
                  type="button"
                  aria-label="Usar mi firma"
                  title="Aplicar mi firma clínica guardada a este documento"
                  disabled={!canApplySignatureProfile}
                  onClick={onApplySignatureProfile}
                  className={specialistSignatureButtonClassName}
                >
                  <UserRoundCheck size={10} />
                  Usar mi firma
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <input
          type="text"
          value={document.medico}
          onChange={event => onPatchDocumentMeta({ medico: event.target.value })}
          readOnly={!canEdit || document.isLocked}
          className="clinical-document-input"
        />
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex min-h-6 items-center">
          <InlineEditableTitle
            value={document.footerEspecialidadLabel}
            onChange={title => onPatchFooterLabel('especialidad', title)}
            onDeactivate={onClearActiveTitleTarget}
            disabled={!canEdit || document.isLocked}
            className="clinical-document-section-title clinical-document-footer-title"
          />
        </div>
        <input
          type="text"
          value={document.especialidad}
          onChange={event => onPatchDocumentMeta({ especialidad: event.target.value })}
          readOnly={!canEdit || document.isLocked}
          className="clinical-document-input"
        />
        {showsPatientSignatureControl ? (
          <div className="mt-2 flex justify-end print:hidden">
            <button
              type="button"
              aria-pressed={!includePatientSignature}
              aria-label={signatureToggleActionLabel}
              title={signatureToggleActionLabel}
              disabled={!canChangePatientSignature}
              onClick={() =>
                onPatchDocumentMeta({ includePatientSignature: !includePatientSignature })
              }
              className={signatureToggleClassName}
            >
              {includePatientSignature ? <FileSignature size={11} /> : <EyeOff size={11} />}
              {signatureToggleLabel}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
};
