import React, { Suspense, useState } from 'react';
import { Move, RotateCcw, Settings2 } from 'lucide-react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import type { PdfSignaturePositionTarget } from '@/components/shared/PdfSignaturePositionerModal';
import {
  useDocumentSignatureSelection,
  type DocumentSignatureAssetSlot,
  type DocumentSignatureSelection,
} from '@/hooks/useDocumentSignatureSelection';
import type { NormalizedSignaturePlacement } from '@/utils/signaturePlacementUtils';

const UserSignatureDialog = lazyWithRetry(() => import('@/components/layout/UserSignatureDialog'));
const PdfSignaturePositionerModal = lazyWithRetry(
  () => import('@/components/shared/PdfSignaturePositionerModal')
);

/** Backwards-compatible hook alias for signature + stamp selection on clinical forms. */
export const useSicSignature = (uid: string | null): DocumentSignatureSelection =>
  useDocumentSignatureSelection(uid);

interface AssetRowProps {
  slot: DocumentSignatureAssetSlot;
  checkboxLabel: string;
  previewAlt: string;
  uploadAriaLabel: string;
  uploadLabel: string;
  replaceLabel: string;
  useSavedLabel: string;
  removeLocalLabel: string;
  loadingLabel: string;
  failedLabel: string;
}

const AssetRow: React.FC<AssetRowProps> = ({
  slot,
  checkboxLabel,
  previewAlt,
  uploadAriaLabel,
  uploadLabel,
  replaceLabel,
  useSavedLabel,
  removeLocalLabel,
  loadingLabel,
  failedLabel,
}) => (
  <div className="clinical-form-signature-group">
    <div className="clinical-form-signature-row">
      <label className="clinical-form-check">
        <input
          type="checkbox"
          checked={slot.include}
          onChange={event => slot.setInclude(event.target.checked)}
        />
        <span>{checkboxLabel}</span>
      </label>
      {slot.url && (
        <img src={slot.url} alt={previewAlt} className="clinical-form-signature-preview" />
      )}
      <label className="clinical-form-button clinical-form-signature-upload">
        <span>{slot.url ? replaceLabel : uploadLabel}</span>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label={uploadAriaLabel}
          className="sr-only"
          onChange={event => {
            slot.attach(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </label>
      {slot.localUrl && (
        <button type="button" className="clinical-form-button" onClick={slot.useSaved}>
          {slot.saved.status === 'ready' ? useSavedLabel : removeLocalLabel}
        </button>
      )}
    </div>
    {slot.busy && (
      <p role="status" className="clinical-form-muted">
        {loadingLabel}
      </p>
    )}
    {slot.failed && (
      <div role="alert" className="clinical-form-notice flex flex-wrap items-center gap-2">
        <span>{failedLabel}</span>
        <button type="button" className="clinical-form-button" onClick={slot.retry}>
          Reintentar
        </button>
      </div>
    )}
    {slot.error && (
      <p role="alert" className="clinical-form-notice">
        {slot.error}
      </p>
    )}
  </div>
);

export interface ClinicalFormSignatureFieldProps {
  signature: DocumentSignatureSelection;
  positionTarget?: PdfSignaturePositionTarget;
  placement?: NormalizedSignaturePlacement | null;
  onPlacementChange?: (next: NormalizedSignaturePlacement | null) => void;
}

/**
 * Shared Firma y Timbre fieldset for all autocompletable clinical forms (PDF / Word / MEDIF).
 * Lets the clinician toggle their saved signature and/or stamp, override locally for a single
 * export without persisting bytes, drag/resize placement on the real PDF page, or open
 * UserSignatureDialog to configure their profile assets.
 */
export const ClinicalFormSignatureField: React.FC<ClinicalFormSignatureFieldProps> = ({
  signature,
  positionTarget,
  placement,
  onPlacementChange,
}) => {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [positionerOpen, setPositionerOpen] = useState(false);
  const hasCustomPlacement = Boolean(placement?.signature || placement?.stamp);

  return (
    <fieldset className="clinical-form-section clinical-form-signature">
      <legend>Firma y timbre</legend>
      <div className="clinical-form-signature-header">
        <span className="clinical-form-muted">
          Se insertan solo al exportar; nunca se guardan en borradores.
        </span>
        <div className="clinical-form-actions">
          {signature.hasAnyAsset && positionTarget && onPlacementChange && (
            <>
              <button
                type="button"
                className="clinical-form-button clinical-form-signature-config"
                onClick={() => setPositionerOpen(true)}
              >
                <Move size={13} aria-hidden="true" />
                <span>
                  {hasCustomPlacement
                    ? 'Ajustar posición y tamaño (personalizada)'
                    : 'Mover / redimensionar en PDF'}
                </span>
              </button>
              {hasCustomPlacement && (
                <button
                  type="button"
                  className="clinical-form-button clinical-form-signature-config"
                  onClick={() => onPlacementChange(null)}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>Restablecer posición</span>
                </button>
              )}
            </>
          )}
          {signature.uid && (
            <button
              type="button"
              className="clinical-form-button clinical-form-signature-config"
              onClick={() => setDialogOpen(true)}
            >
              <Settings2 size={13} aria-hidden="true" />
              <span>Configurar mi firma y timbre</span>
            </button>
          )}
        </div>
      </div>

      <AssetRow
        slot={signature.signature}
        checkboxLabel="Adjuntar firma al documento"
        previewAlt="Firma seleccionada para el documento"
        uploadAriaLabel="Adjuntar imagen de firma"
        uploadLabel="Subir firma"
        replaceLabel="Cambiar firma"
        useSavedLabel="Usar mi firma guardada"
        removeLocalLabel="Quitar firma"
        loadingLabel="Cargando firma…"
        failedLabel="No se pudo cargar tu firma guardada. Sube una imagen o desmarca la firma."
      />

      <AssetRow
        slot={signature.stamp}
        checkboxLabel="Adjuntar timbre al documento"
        previewAlt="Timbre seleccionado para el documento"
        uploadAriaLabel="Adjuntar imagen de timbre"
        uploadLabel="Subir timbre"
        replaceLabel="Cambiar timbre"
        useSavedLabel="Usar mi timbre guardado"
        removeLocalLabel="Quitar timbre"
        loadingLabel="Cargando timbre…"
        failedLabel="No se pudo cargar tu timbre guardado. Sube una imagen o desmarca el timbre."
      />

      {dialogOpen && signature.uid && (
        <Suspense fallback={null}>
          <UserSignatureDialog
            key={signature.uid}
            uid={signature.uid}
            onClose={() => setDialogOpen(false)}
          />
        </Suspense>
      )}

      {positionerOpen && positionTarget && onPlacementChange && (
        <Suspense fallback={null}>
          <PdfSignaturePositionerModal
            target={positionTarget}
            signatureUrl={signature.signature.url}
            stampUrl={signature.stamp.url}
            initialPlacement={placement ?? null}
            onApply={onPlacementChange}
            onClose={() => setPositionerOpen(false)}
          />
        </Suspense>
      )}
    </fieldset>
  );
};

/** Backwards-compatible alias used by SIC tests and imports. */
export const SicSignatureField = ClinicalFormSignatureField;
