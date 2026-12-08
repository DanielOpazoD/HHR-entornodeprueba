import React, { useRef, useState } from 'react';
import { ImagePlus, PenLine, ShieldCheck, Sparkles, Stamp, Trash2 } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { useUserSignatureEditor, type UserSignatureImage } from '@/hooks/useUserSignatureImage';
import type {
  UserSignatureAssetKind,
  UserSignatureService,
} from '@/services/user-profile/userSignatureService';
import { prepareSignatureImageFile } from '@/utils/signatureImageUtils';

interface UserSignatureDialogProps {
  uid: string;
  onClose: () => void;
  service?: UserSignatureService;
}

interface AssetCardProps {
  kind: UserSignatureAssetKind;
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  image: UserSignatureImage;
  busy: boolean;
  errorMessage: string | null;
  previewAlt: string;
  emptyText: string;
  errorText: string;
  inputId: string;
  inputLabel: string;
  uploadLabel: string;
  deleteAriaLabel: string;
  onSelectFile: (file: File | undefined) => void;
  onRemove: () => void;
  onRetry: () => void;
}

const CHECKERBOARD_STYLE: React.CSSProperties = {
  backgroundImage:
    'linear-gradient(45deg, #f1f5f9 25%, transparent 25%), linear-gradient(-45deg, #f1f5f9 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #f1f5f9 75%), linear-gradient(-45deg, transparent 75%, #f1f5f9 75%)',
  backgroundSize: '14px 14px',
  backgroundPosition: '0 0, 0 7px, 7px -7px, -7px 0px',
  backgroundColor: '#ffffff',
};

const AssetCard: React.FC<AssetCardProps> = ({
  title,
  subtitle,
  icon,
  image,
  busy,
  errorMessage,
  previewAlt,
  emptyText,
  errorText,
  inputId,
  inputLabel,
  uploadLabel,
  deleteAriaLabel,
  onSelectFile,
  onRemove,
  onRetry,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const handleFile = (file: File | undefined) => {
    if (inputRef.current) inputRef.current.value = '';
    onSelectFile(file);
  };

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-slate-200/90 bg-white p-4 shadow-sm">
      <div className="flex items-start gap-2.5">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-slate-800">{title}</h3>
          <p className="text-xs text-slate-500">{subtitle}</p>
        </div>
      </div>

      <div
        onDragOver={event => {
          event.preventDefault();
          if (!busy) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          if (!busy) handleFile(event.dataTransfer.files?.[0]);
        }}
        style={image.status === 'ready' ? CHECKERBOARD_STYLE : undefined}
        className={`flex h-32 items-center justify-center rounded-lg border-2 border-dashed p-3 transition-colors ${
          dragging
            ? 'border-sky-400 bg-sky-50/70'
            : image.status === 'ready'
              ? 'border-slate-200'
              : 'border-slate-300 bg-slate-50/80'
        }`}
      >
        {image.status === 'ready' ? (
          <img
            src={image.url}
            alt={previewAlt}
            className="max-h-full max-w-full object-contain"
            draggable={false}
          />
        ) : image.status === 'error' ? (
          <div className="flex flex-col items-center gap-2 text-center">
            <span className="text-xs text-amber-700">{errorText}</span>
            <button
              type="button"
              onClick={onRetry}
              className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-50"
            >
              Reintentar
            </button>
          </div>
        ) : (
          <span className="text-center text-xs text-slate-500">
            {image.status === 'loading' ? 'Cargando…' : emptyText}
          </span>
        )}
      </div>

      <input
        id={inputId}
        name={inputId}
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        aria-label={inputLabel}
        onChange={event => handleFile(event.target.files?.[0])}
      />

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {errorMessage}
        </div>
      )}

      <div className="mt-auto grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 shadow-sm transition-colors hover:bg-slate-50 disabled:opacity-50"
        >
          <ImagePlus size={14} />
          {busy ? 'Guardando…' : image.status === 'ready' ? 'Reemplazar' : uploadLabel}
        </button>
        <button
          type="button"
          aria-label={deleteAriaLabel}
          onClick={onRemove}
          disabled={busy || image.status !== 'ready'}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-semibold text-red-600 shadow-sm transition-colors hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-45"
        >
          <Trash2 size={14} />
          Eliminar
        </button>
      </div>
    </section>
  );
};

/** Where a clinician manages their personal signature and stamp for autocompletable documents. */
export default function UserSignatureDialog({ uid, onClose, service }: UserSignatureDialogProps) {
  const {
    signature,
    stamp,
    busy,
    busyKind,
    signatureMessage,
    stampMessage,
    saveAsset,
    removeAsset,
    retryAsset,
  } = useUserSignatureEditor(uid, service);
  const [removeWhiteBg, setRemoveWhiteBg] = useState(false);
  const [processingKind, setProcessingKind] = useState<UserSignatureAssetKind | null>(null);
  const [processingErrors, setProcessingErrors] = useState<
    Record<UserSignatureAssetKind, string | null>
  >({ signature: null, stamp: null });

  const handleSelectFile = async (kind: UserSignatureAssetKind, file: File | undefined) => {
    if (!file) return;
    setProcessingErrors(prev => ({ ...prev, [kind]: null }));
    if (!removeWhiteBg) {
      saveAsset(kind, file);
      return;
    }
    setProcessingKind(kind);
    try {
      const cleaned = await prepareSignatureImageFile(file, {
        removeWhiteBackground: true,
        label: kind === 'stamp' ? 'el timbre' : 'la firma',
      });
      saveAsset(kind, cleaned);
    } catch (error) {
      setProcessingErrors(prev => ({
        ...prev,
        [kind]:
          error instanceof Error
            ? error.message
            : 'No se pudo procesar el fondo de la imagen seleccionada.',
      }));
    } finally {
      setProcessingKind(null);
    }
  };

  const hasAnyReady = signature.status === 'ready' || stamp.status === 'ready';

  return (
    <BaseModal
      isOpen={true}
      onClose={onClose}
      title="Mi firma y timbre"
      icon={<PenLine size={18} />}
      size="lg"
      backdropZIndex={80}
      variant="white"
      closeOnBackdrop={false}
      dataTestId="user-signature-dialog"
    >
      <div className="space-y-4">
        <div className="flex items-start gap-2.5 rounded-xl border border-sky-100 bg-sky-50/70 px-3.5 py-2.5 text-xs text-slate-700">
          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-sky-600" />
          <p className="leading-relaxed">
            Se inserta en solicitudes de laboratorio, imágenes, encuesta de contraste,
            consentimiento informado, MEDIF, interconsultas y formularios autocompletables.{' '}
            <strong className="font-semibold text-slate-800">Solo usted puede verlos</strong>; nunca
            quedan guardados en el navegador de este equipo.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <AssetCard
            kind="signature"
            title="Mi firma"
            subtitle="Trazo manuscrito sobre fondo transparente o blanco"
            icon={<PenLine size={16} />}
            image={signature}
            busy={busy || processingKind === 'signature'}
            errorMessage={processingErrors.signature ?? signatureMessage}
            previewAlt="Vista previa de mi firma"
            emptyText="Aún no tiene una firma guardada."
            errorText="No se pudo cargar su firma."
            inputId="user-signature-upload-input"
            inputLabel="Imagen de la firma"
            uploadLabel="Subir firma"
            deleteAriaLabel="Eliminar firma"
            onSelectFile={file => void handleSelectFile('signature', file)}
            onRemove={() => removeAsset('signature')}
            onRetry={() => retryAsset('signature')}
          />

          <AssetCard
            kind="stamp"
            title="Mi timbre"
            subtitle="Timbre profesional con nombre, RUT y especialidad"
            icon={<Stamp size={16} />}
            image={stamp}
            busy={busy || processingKind === 'stamp'}
            errorMessage={processingErrors.stamp ?? stampMessage}
            previewAlt="Vista previa de mi timbre"
            emptyText="Aún no tiene un timbre guardado."
            errorText="No se pudo cargar su timbre."
            inputId="user-stamp-upload-input"
            inputLabel="Imagen del timbre"
            uploadLabel="Subir timbre"
            deleteAriaLabel="Eliminar timbre"
            onSelectFile={file => void handleSelectFile('stamp', file)}
            onRemove={() => removeAsset('stamp')}
            onRetry={() => retryAsset('stamp')}
          />
        </div>

        <div className="flex flex-col gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={removeWhiteBg}
              onChange={event => setRemoveWhiteBg(event.target.checked)}
              disabled={busy || processingKind !== null}
              className="h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
            />
            <Sparkles size={14} className="shrink-0 text-amber-500" />
            <span>Quitar fondo blanco y recortar bordes al subir (para fotos o escaneos)</span>
          </label>
          <span className="text-[11px] text-slate-500">PNG, JPG o WEBP · máx. 500 KB</span>
        </div>

        {hasAnyReady && (
          <div
            data-testid="signature-stamp-combined-preview"
            className="rounded-xl border border-slate-200 bg-white px-4 py-3"
          >
            <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Vista previa combinada en documento
            </p>
            <div className="mx-auto flex max-w-sm flex-col items-center">
              <div className="flex h-14 w-full items-end justify-center gap-3 px-2 pb-1">
                {signature.status === 'ready' && (
                  <img
                    src={signature.url}
                    alt="Ejemplo de firma en documento"
                    className="max-h-12 max-w-[52%] object-contain"
                    draggable={false}
                  />
                )}
                {stamp.status === 'ready' && (
                  <img
                    src={stamp.url}
                    alt="Ejemplo de timbre en documento"
                    className="max-h-12 max-w-[44%] object-contain"
                    draggable={false}
                  />
                )}
              </div>
              <div className="w-full border-t border-slate-700 pt-1 text-center text-[10px] font-semibold uppercase tracking-wide text-slate-600">
                Firma y Timbre del Médico Solicitante
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between border-t border-slate-100 pt-3">
          <span className="text-[11px] text-slate-400">
            {busyKind === 'stamp'
              ? 'Actualizando timbre…'
              : busyKind === 'signature'
                ? 'Actualizando firma…'
                : 'Arrastra una imagen sobre cada recuadro o haz clic para subir.'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-200"
          >
            Listo
          </button>
        </div>
      </div>
    </BaseModal>
  );
}
