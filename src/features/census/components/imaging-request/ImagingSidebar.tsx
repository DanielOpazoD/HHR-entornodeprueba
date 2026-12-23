import React from 'react';
import {
  ArrowUpRight,
  PencilLine,
  RotateCcw,
  Settings,
  Type,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import { IMAGING_DOCUMENT_OPTIONS } from './imagingRequestDialogController';
import type { DocumentOption, EditableField, MarkTool } from './types';
import type { DocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';

interface ImagingSidebarProps {
  selectedDoc: DocumentOption;
  setSelectedDoc: (doc: DocumentOption) => void;
  onEdit: (field: EditableField) => void;
  toolMode: MarkTool;
  setToolMode: (mode: MarkTool) => void;
  markCount: number;
  handleUndoMark: () => void;
  signing: DocumentSignatureSelection;
  onConfigureSignature?: () => void;
  onResetSignaturePlacement?: () => void;
}

const rowClass =
  'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-slate-50 hover:text-teal-800';
const iconClass =
  'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-teal-800';
const headingClass =
  'mb-1 flex min-h-6 items-center justify-between pl-2 text-[11px] font-semibold text-slate-500';

export const ImagingSidebar: React.FC<ImagingSidebarProps> = ({
  selectedDoc,
  setSelectedDoc,
  onEdit,
  toolMode,
  setToolMode,
  markCount,
  handleUndoMark,
  signing,
  onConfigureSignature,
  onResetSignaturePlacement,
}) => (
  <aside
    aria-label="Herramientas de imagenología"
    className="grid shrink-0 grid-cols-2 content-start gap-x-2 overflow-y-auto overscroll-contain p-2 text-xs font-medium text-slate-700 max-md:max-h-[38dvh] md:block md:w-60 md:divide-y md:divide-slate-100 md:p-3"
  >
    <div role="group" aria-label="Documentos" className="space-y-0.5 pb-2 md:pb-3">
      {IMAGING_DOCUMENT_OPTIONS.map(({ id, title, icon: Icon }) => (
        <button
          type="button"
          key={id}
          onClick={() => setSelectedDoc(id)}
          aria-pressed={selectedDoc === id}
          className={
            rowClass +
            ' aria-pressed:bg-teal-50 aria-pressed:font-semibold aria-pressed:text-teal-800'
          }
        >
          <Icon size={15} aria-hidden="true" className="shrink-0" />
          {title}
        </button>
      ))}
    </div>
    <div className="md:py-3">
      <h4 className={headingClass}>Editar en la planilla</h4>
      {(
        [
          ['diagnostico', 'Diagnóstico'],
          ['medicoTratante', 'Médico solicitante'],
        ] as const
      ).map(([key, title]) => (
        <button type="button" key={key} className={rowClass} onClick={() => onEdit(key)}>
          <PencilLine aria-hidden="true" size={14} className="shrink-0 text-slate-500" />
          {title}
          <ArrowUpRight
            size={13}
            aria-hidden="true"
            className="ml-auto shrink-0 text-slate-400 max-md:hidden"
          />
        </button>
      ))}
    </div>
    <div className="md:py-3">
      <h4 className={headingClass}>Marcar</h4>
      <div
        className="flex gap-0.5 rounded-lg bg-slate-100 p-0.5"
        role="group"
        aria-label="Modo de marcado"
      >
        {(
          [
            { id: 'cross', icon: X, title: 'Cruz' },
            { id: 'text', icon: Type, title: 'Texto' },
          ] as const
        ).map(({ id, icon: Icon, title }) => (
          <button
            type="button"
            key={id}
            onClick={() => setToolMode(toolMode === id ? null : id)}
            aria-pressed={toolMode === id}
            className="flex h-8 flex-1 items-center justify-center gap-1 rounded-md hover:bg-white/70 aria-pressed:bg-teal-700 aria-pressed:text-white"
          >
            <Icon size={14} aria-hidden="true" /> {title}
          </button>
        ))}
      </div>
      {markCount > 0 && (
        <div className="mt-1 flex flex-wrap items-center justify-between pl-2 text-[11px] text-slate-500">
          <span role="status">
            {markCount} {markCount === 1 ? 'marca' : 'marcas'}
          </span>
          <button
            type="button"
            className="flex items-center gap-1 rounded-md p-1.5 text-teal-700 hover:bg-teal-50"
            onClick={handleUndoMark}
          >
            <Undo2 size={13} aria-hidden="true" /> Deshacer
          </button>
        </div>
      )}
    </div>
    <div className="md:pt-2">
      <div className={headingClass}>
        <h4>Firma y timbre</h4>
        {onConfigureSignature && (
          <button
            type="button"
            aria-label="Configurar firma y timbre"
            title="Configurar firma y timbre"
            className={iconClass}
            onClick={onConfigureSignature}
          >
            <Settings size={15} />
          </button>
        )}
      </div>
      {[signing.signature, signing.stamp].map(slot => {
        const name = slot.kind === 'signature' ? 'firma' : 'timbre';
        const upload = 'Adjuntar ' + name + ' temporal para imágenes';
        return (
          <div key={slot.kind} className="flex items-center pl-2">
            <label className="flex min-h-8 flex-1 cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                aria-label={'Incluir ' + name}
                checked={slot.include}
                onChange={e => slot.setInclude(e.target.checked)}
                className="size-3.5 accent-teal-700"
              />
              {name === 'firma' ? 'Firma' : 'Timbre'}
              {slot.url && (
                <span
                  className="size-1.5 rounded-full bg-emerald-500"
                  title="Lista para imprimir"
                />
              )}
            </label>
            {/* The file input is visually hidden, so its label shows the focus ring. */}
            <label
              className={`${iconClass} cursor-pointer has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-teal-700`}
              title={upload}
            >
              <Upload size={14} />
              <input
                type="file"
                aria-label={upload}
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={e => {
                  slot.attach(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        );
      })}
      {onResetSignaturePlacement && (
        <button
          type="button"
          onClick={onResetSignaturePlacement}
          className={rowClass + ' text-[11px] text-teal-700'}
        >
          <RotateCcw size={13} /> Restablecer posición
        </button>
      )}
      {(signing.signature.error || signing.stamp.error) && (
        <p role="alert" className="mt-1.5 text-[11px] text-rose-700">
          {signing.signature.error || signing.stamp.error}
        </p>
      )}
      {signing.failed && (
        <div role="alert" className="mt-1.5 text-[11px] text-amber-800">
          No se pudo cargar la firma o el timbre. Sube una imagen o desmarca la opción.
          <button
            type="button"
            className="ml-1 underline"
            onClick={() => {
              if (signing.signature.failed) signing.signature.retry();
              if (signing.stamp.failed) signing.stamp.retry();
            }}
          >
            Reintentar
          </button>
        </div>
      )}
    </div>
  </aside>
);
