import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  Maximize2,
  Minimize2,
  RotateCw,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';
import {
  LIGHTBOX_MAX_SCALE,
  LIGHTBOX_MIN_SCALE,
  useImageLightboxZoom,
} from '@/hooks/useImageLightboxZoom';

interface PrescriptionImageLightboxProps {
  imageUrl: string | null;
  altText?: string;
  counterLabel?: string;
  onClose: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  canGoPrevious?: boolean;
  canGoNext?: boolean;
  onDelete?: () => Promise<void> | void;
  deletePending?: boolean;
  errorMessage?: string | null;
  onRetry?: () => void;
}

export const PrescriptionImageLightbox: React.FC<PrescriptionImageLightboxProps> = ({
  imageUrl,
  altText = 'Receta',
  counterLabel,
  onClose,
  onPrevious,
  onNext,
  canGoPrevious = false,
  canGoNext = false,
  onDelete,
  deletePending = false,
  errorMessage = null,
  onRetry,
}) => {
  const { modalRef } = useBaseModalLifecycle({ isOpen: true, onClose });
  const zoom = useImageLightboxZoom({ idleCursor: 'zoom-in' });
  const { zoomIn, zoomOut, resetZoom, rotateClockwise, reset, setZoom } = zoom;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft' && canGoPrevious) onPrevious?.();
      if (event.key === 'ArrowRight' && canGoNext) onNext?.();
      if (event.key === '+' || event.key === '=') zoomIn();
      if (event.key === '-') zoomOut();
      if (event.key === '0') resetZoom();
      if (event.key.toLowerCase() === 'r') rotateClockwise();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canGoNext, canGoPrevious, onNext, onPrevious, zoomIn, zoomOut, resetZoom, rotateClockwise]);

  return createPortal(
    <div
      ref={modalRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Vista ampliada de la receta"
      className="fixed inset-0 z-[200] flex flex-col bg-black/90 backdrop-blur-sm outline-none"
      onWheel={zoom.handlers.onWheel}
    >
      <header className="flex items-center justify-between gap-2 border-b border-white/10 bg-black/40 px-3 py-2 text-white">
        <p className="text-xs font-semibold uppercase tracking-wider opacity-80">
          {Math.round(zoom.scale * 100)}%
        </p>
        <div className="flex items-center gap-1">
          {counterLabel && <span className="px-2 text-xs text-white/70">{counterLabel}</span>}
          <button
            type="button"
            onClick={zoomOut}
            disabled={zoom.scale <= LIGHTBOX_MIN_SCALE}
            className="inline-flex items-center gap-1 rounded-md border border-white/20 px-2 py-1 text-xs hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Reducir zoom"
          >
            <ZoomOut size={14} />
          </button>
          <button
            type="button"
            onClick={zoomIn}
            disabled={zoom.scale >= LIGHTBOX_MAX_SCALE}
            className="inline-flex items-center gap-1 rounded-md border border-white/20 px-2 py-1 text-xs hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Aumentar zoom"
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            onClick={rotateClockwise}
            className="inline-flex items-center gap-1 rounded-md border border-white/20 px-2 py-1 text-xs hover:bg-white/10"
            aria-label="Rotar 90°"
          >
            <RotateCw size={14} />
          </button>
          <button
            type="button"
            onClick={reset}
            className="inline-flex items-center gap-1 rounded-md border border-white/20 px-2 py-1 text-xs hover:bg-white/10"
            aria-label="Restablecer"
          >
            {zoom.isZoomed ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          {onDelete && (
            <button
              type="button"
              onClick={() => void onDelete()}
              disabled={deletePending}
              className="inline-flex items-center gap-1 rounded-md border border-red-300/40 bg-red-500/20 px-2 py-1 text-xs text-red-100 hover:bg-red-500/30 disabled:cursor-not-allowed disabled:opacity-50"
              aria-label="Eliminar receta"
            >
              {deletePending ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Trash2 size={14} />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="ml-1 inline-flex items-center gap-1 rounded-md border border-white/20 bg-white/10 px-2 py-1 text-xs hover:bg-white/20"
            aria-label="Cerrar"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      <div
        className="relative flex flex-1 select-none items-center justify-center overflow-hidden touch-none"
        onTouchMove={zoom.handlers.onTouchMove}
        onTouchEnd={zoom.handlers.onTouchEnd}
        onClick={event => {
          if (event.target === event.currentTarget && !zoom.isZoomed) onClose();
        }}
      >
        {onPrevious && (
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              onPrevious();
            }}
            disabled={!canGoPrevious}
            aria-label="Receta anterior"
            className="absolute left-3 top-1/2 z-10 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-black/40 text-white shadow-lg hover:bg-black/60 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ChevronLeft size={22} />
          </button>
        )}
        {errorMessage ? (
          <div
            role="alert"
            className="flex max-w-md flex-col items-center gap-3 rounded-lg border border-red-400/40 bg-slate-900/90 px-5 py-4 text-center text-sm text-white shadow-xl"
          >
            <p>{errorMessage}</p>
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="rounded-md border border-white/25 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/20"
              >
                Reintentar
              </button>
            )}
          </div>
        ) : imageUrl ? (
          <img
            src={imageUrl}
            alt={altText}
            draggable={false}
            onPointerDown={zoom.handlers.onPointerDown}
            onPointerMove={zoom.handlers.onPointerMove}
            onPointerUp={zoom.handlers.onPointerUp}
            onPointerCancel={zoom.handlers.onPointerCancel}
            onDoubleClick={() => {
              if (zoom.isZoomed) {
                reset();
              } else {
                setZoom(2);
              }
            }}
            style={{
              ...zoom.style,
              maxWidth: '100%',
              maxHeight: '100%',
            }}
            className="block object-contain"
          />
        ) : (
          <div
            role="status"
            aria-label="Cargando receta"
            className="inline-flex items-center gap-2 rounded-md border border-white/15 bg-black/40 px-3 py-2 text-sm text-white/80"
          >
            <Loader2 size={16} className="animate-spin" />
            Cargando receta
          </div>
        )}
        {onNext && (
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              onNext();
            }}
            disabled={!canGoNext}
            aria-label="Receta siguiente"
            className="absolute right-3 top-1/2 z-10 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/20 bg-black/40 text-white shadow-lg hover:bg-black/60 disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ChevronRight size={22} />
          </button>
        )}
      </div>

      <footer className="border-t border-white/10 bg-black/40 px-3 py-1.5 text-center text-[11px] text-white/70">
        Doble click para zoom · Rueda para acercar · Arrastra cuando esté ampliada · ESC para cerrar
      </footer>
    </div>,
    document.body
  );
};
