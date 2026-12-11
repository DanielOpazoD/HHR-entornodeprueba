import React from 'react';
import {
  Move,
  PenLine,
  RotateCcw,
  Settings2,
  Stamp,
  Target,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import { DocumentOption, DocumentTypeOption } from './types';
import type { CustomMark } from '@/features/census/components/imaging-request/imagingRequestPdfService';
import type { DocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';

interface ImagingSidebarProps {
  documents: DocumentTypeOption[];
  selectedDoc: DocumentOption;
  setSelectedDoc: (doc: DocumentOption) => void;
  requestingPhysician: string;
  setRequestingPhysician: (val: string) => void;
  toolMode: 'cross' | 'text';
  setToolMode: (mode: 'cross' | 'text') => void;
  marks: CustomMark[];
  handleUndoMark: () => void;
  signing?: DocumentSignatureSelection;
  onConfigureSignature?: () => void;
  hasCustomSignaturePlacement?: boolean;
  onResetSignaturePlacement?: () => void;
}

export const ImagingSidebar: React.FC<ImagingSidebarProps> = ({
  documents,
  selectedDoc,
  setSelectedDoc,
  requestingPhysician,
  setRequestingPhysician,
  toolMode,
  setToolMode,
  marks,
  handleUndoMark,
  signing,
  onConfigureSignature,
  hasCustomSignaturePlacement,
  onResetSignaturePlacement,
}) => {
  return (
    <div className="w-72 flex-shrink-0 self-start max-h-full overflow-y-auto rounded-lg border border-slate-200 bg-white">
      {/* Physician Input */}
      <div className="border-b border-slate-100 px-3.5 py-3">
        <label className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
          Médico solicitante
        </label>
        <input
          type="text"
          placeholder="Nombre y Apellido"
          value={requestingPhysician}
          onChange={e => setRequestingPhysician(e.target.value)}
          className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 transition-colors placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
        />
      </div>

      {/* Documents */}
      <div className="border-b border-slate-100 px-3.5 py-3">
        <h3 className="mb-2 text-[11px] font-medium text-slate-500">Documentos</h3>
        <div className="flex flex-col gap-1.5">
          {documents.map(doc => {
            const Icon = doc.icon;
            const isSelected = selectedDoc === doc.id;

            return (
              <button
                key={doc.id}
                onClick={() => !doc.disabled && setSelectedDoc(doc.id)}
                disabled={doc.disabled}
                className={`
                  group/doc w-full text-left px-2.5 py-2 rounded-lg border flex items-start gap-2.5 transition-colors
                  ${
                    doc.disabled
                      ? 'opacity-40 cursor-not-allowed border-transparent bg-slate-50'
                      : isSelected
                        ? 'border-teal-600 bg-teal-50/70'
                        : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                  }
                `}
              >
                <div
                  className={`shrink-0 p-1.5 rounded-md mt-0.5 transition-colors ${
                    isSelected
                      ? 'bg-teal-700 text-white'
                      : 'bg-slate-100 text-slate-400 group-hover/doc:text-teal-700'
                  }`}
                >
                  <Icon size={14} />
                </div>
                <div className="flex-1 min-w-0">
                  <p
                    className={`text-xs font-semibold ${isSelected ? 'text-teal-900' : 'text-slate-700'}`}
                  >
                    {doc.title}
                  </p>
                  <p
                    className={`text-[11px] mt-0.5 leading-snug ${isSelected ? 'text-teal-700/80' : 'text-slate-400'}`}
                  >
                    {doc.subtitle}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Firma y Timbre */}
      {signing && (
        <div className="border-b border-slate-100 px-3.5 py-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-medium text-slate-500">Firma y timbre</h3>
            {onConfigureSignature && (
              <button
                type="button"
                onClick={onConfigureSignature}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-teal-700 transition-colors hover:bg-teal-50"
              >
                <Settings2 size={11} />
                Configurar
              </button>
            )}
          </div>
          <div className="space-y-1.5">
            {(
              [
                {
                  slot: signing.signature,
                  label: 'Incluir firma',
                  uploadAria: 'Adjuntar firma temporal para imágenes',
                  icon: <PenLine size={12} className="text-slate-400" />,
                },
                {
                  slot: signing.stamp,
                  label: 'Incluir timbre',
                  uploadAria: 'Adjuntar timbre temporal para imágenes',
                  icon: <Stamp size={12} className="text-slate-400" />,
                },
              ] as const
            ).map(({ slot, label, uploadAria, icon }) => (
              <div
                key={slot.kind}
                className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5"
              >
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={slot.include}
                    onChange={event => slot.setInclude(event.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  {icon}
                  <span className="truncate font-medium">{label}</span>
                  {slot.url && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500"
                      title="Listo para imprimir"
                    />
                  )}
                </label>
                <label
                  title="Cargar imagen solo para este documento"
                  className="inline-flex cursor-pointer items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 transition-colors hover:border-teal-300 hover:text-teal-700"
                >
                  <Upload size={10} />
                  <span>{slot.localUrl ? 'Cambiar' : 'Subir'}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    aria-label={uploadAria}
                    className="sr-only"
                    onChange={event => {
                      slot.attach(event.target.files?.[0]);
                      event.target.value = '';
                    }}
                  />
                </label>
              </div>
            ))}
          </div>
          {signing.hasAnyAsset && (
            <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-slate-500">
              <span className="inline-flex items-center gap-1">
                <Move size={10} className="shrink-0 text-teal-600" />
                Arrastra y redimensiona en la vista previa
              </span>
              {hasCustomSignaturePlacement && onResetSignaturePlacement && (
                <button
                  type="button"
                  onClick={onResetSignaturePlacement}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-600 transition-colors hover:border-teal-300 hover:text-teal-700"
                >
                  <RotateCcw size={10} />
                  Restablecer
                </button>
              )}
            </div>
          )}
          {(signing.signature.error || signing.stamp.error) && (
            <p role="alert" className="mt-1.5 text-[11px] text-rose-600">
              {signing.signature.error || signing.stamp.error}
            </p>
          )}
          {(signing.signature.failed || signing.stamp.failed) && (
            <div
              role="alert"
              className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-amber-700"
            >
              <span>
                No se pudo cargar su firma o timbre guardado. Sube una imagen o desmarca la opción.
              </span>
              <button
                type="button"
                onClick={() => {
                  if (signing.signature.failed) signing.signature.retry();
                  if (signing.stamp.failed) signing.stamp.retry();
                }}
                className="rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 hover:bg-amber-50"
              >
                Reintentar
              </button>
            </div>
          )}
        </div>
      )}

      {/* Marking tools */}
      <div className="px-3.5 py-3">
        <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
            <Target size={13} className="text-teal-700" />
            Marcado interactivo
          </h4>
          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
            Haz clic en el formulario para agregar cruces (
            <span className="font-semibold text-slate-700">X</span>) o texto libre.
          </p>

          <div className="mt-2 flex gap-1.5">
            <button
              onClick={() => setToolMode('cross')}
              className={`flex-1 py-1.5 px-2 rounded-md flex items-center justify-center gap-1 text-[11px] font-semibold transition-colors ${
                toolMode === 'cross'
                  ? 'bg-teal-700 text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:border-slate-300 hover:text-slate-800'
              }`}
            >
              <Target size={11} /> Cruz (X)
            </button>
            <button
              onClick={() => setToolMode('text')}
              className={`flex-1 py-1.5 px-2 rounded-md flex items-center justify-center gap-1 text-[11px] font-semibold transition-colors ${
                toolMode === 'text'
                  ? 'bg-teal-700 text-white'
                  : 'bg-white text-slate-600 border border-slate-200 hover:border-slate-300 hover:text-slate-800'
              }`}
            >
              <Type size={11} /> Texto
            </button>
          </div>
          {marks.length > 0 && (
            <div className="mt-2 flex items-center justify-between">
              <span className="text-[11px] font-medium text-teal-700">
                {marks.length} {marks.length === 1 ? 'marca' : 'marcas'}
              </span>
              <button
                onClick={handleUndoMark}
                className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-1 text-[11px] font-medium text-red-600 transition-colors hover:bg-red-50 hover:border-red-300"
              >
                <Undo2 size={11} /> Deshacer
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
