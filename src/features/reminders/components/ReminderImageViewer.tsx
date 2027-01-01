import React from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import clsx from 'clsx';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

type ReminderImageViewMode = 'fit' | 'actual';

const VIEW_MODE_OPTIONS: Array<{ value: ReminderImageViewMode; label: string }> = [
  { value: 'fit', label: 'Ajustar a ventana' },
  { value: 'actual', label: 'Tamaño real' },
];

interface ReminderImageViewerProps {
  src: string;
  alt: string;
  onClose: () => void;
}

/**
 * Visor a ventana completa de la imagen de un aviso. Abre ajustada a la ventana (completa, sin
 * recorte ni scroll y sin agrandarla sobre su tamaño natural) y permite verla a tamaño real con scroll.
 */
export const ReminderImageViewer: React.FC<ReminderImageViewerProps> = ({ src, alt, onClose }) => {
  const [mode, setMode] = React.useState<ReminderImageViewMode>('fit');
  const closeButtonRef = React.useRef<HTMLButtonElement>(null);
  const { modalRef } = useBaseModalLifecycle<HTMLDivElement>({
    isOpen: true,
    onClose,
    initialFocusRef: closeButtonRef,
  });

  if (typeof document === 'undefined' || !document.body) return null;

  const closeFromBackdrop = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget) onClose();
  };

  return createPortal(
    <div
      ref={modalRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Imagen ampliada: ${alt}`}
      tabIndex={-1}
      style={{ zIndex: LAYER_Z_INDEX.modalViewer }}
      className="fixed inset-0 flex flex-col bg-slate-950/95 outline-none print:hidden"
      onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        // Si el visor está sobre otro modal, Escape cierra sólo el visor.
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex h-12 shrink-0 items-center gap-3 px-3">
        <p className="min-w-0 flex-1 truncate text-xs font-medium text-white/80">{alt}</p>
        <div
          role="group"
          aria-label="Tamaño de la imagen"
          className="flex shrink-0 overflow-hidden rounded-lg border border-white/20"
        >
          {VIEW_MODE_OPTIONS.map(option => (
            <button
              key={option.value}
              type="button"
              aria-pressed={mode === option.value}
              onClick={() => setMode(option.value)}
              className={clsx(
                'px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white',
                mode === option.value
                  ? 'bg-white text-slate-900'
                  : 'text-white/80 hover:bg-white/10 hover:text-white'
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
        <button
          ref={closeButtonRef}
          type="button"
          onClick={onClose}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/20 px-2.5 py-1.5 text-xs font-semibold text-white/90 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          <X size={14} aria-hidden="true" />
          Cerrar
        </button>
      </div>

      {mode === 'fit' ? (
        <div
          data-testid="reminder-image-viewer-stage"
          className="relative min-h-0 flex-1 overflow-hidden"
          onClick={closeFromBackdrop}
        >
          <img
            src={src}
            alt={alt}
            className="absolute inset-3 m-auto max-h-[calc(100%-1.5rem)] max-w-[calc(100%-1.5rem)] object-contain"
          />
        </div>
      ) : (
        <div
          data-testid="reminder-image-viewer-stage"
          className="flex min-h-0 flex-1 overflow-auto p-3"
          onClick={closeFromBackdrop}
        >
          <img src={src} alt={alt} className="m-auto block max-w-none shrink-0" />
        </div>
      )}
    </div>,
    document.body
  );
};
