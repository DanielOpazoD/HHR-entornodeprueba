import React, { useEffect, useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Clock,
  User,
  Weight,
  Download,
  Camera,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Pencil,
  Check,
} from 'lucide-react';
import type { WoundCarePhoto } from '@/features/wound-care/types/woundCare';
import { formatFileSize, formatCompressionRatio } from '../controllers/photoUploadController';
import { useImageLightboxZoom } from '@/features/wound-care/hooks/useImageLightboxZoom';
import { resolvePhotoWallClock } from '@/features/wound-care/use-cases/woundCarePhotoTime';
import { formatDateDDMMYYYY, formatDateTimeCL } from '@/utils/dateDisplayUtils';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { useScrollLock } from '@/hooks/useScrollLock';
import { useAuthenticatedStorageUrl } from '@/features/wound-care/hooks/useAuthenticatedStorageUrl';
import { woundCareStorageService } from '@/features/wound-care/services/woundCareStorageService';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

interface PhotoLightboxProps {
  photos: WoundCarePhoto[];
  currentIndex: number;
  onClose: () => void;
  onNavigate: (index: number) => void;
  onEditDescription?: (
    photoId: string,
    description: string
  ) => Promise<{ success: boolean; error?: string }>;
}

const formatTakenDate = (photo: WoundCarePhoto): string =>
  formatDateDDMMYYYY(resolvePhotoWallClock(photo).date);

// ============================================================================
// Component
// ============================================================================

export const PhotoLightbox: React.FC<PhotoLightboxProps> = ({
  photos,
  currentIndex,
  onClose,
  onNavigate,
  onEditDescription,
}) => {
  const photo = photos[currentIndex];
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < photos.length - 1;

  const dialogRef = useRef<HTMLDivElement>(null);
  const descInputRef = useRef<HTMLInputElement>(null);
  const isMountedRef = useRef(true);
  const editSessionRef = useRef(0);
  const isSavingDescRef = useRef(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [isEditingDesc, setIsEditingDesc] = useState(false);
  const [editDesc, setEditDesc] = useState('');
  const [isSavingDesc, setIsSavingDesc] = useState(false);
  const [descError, setDescError] = useState<string | null>(null);
  const zoom = useImageLightboxZoom();
  const { reset: resetZoom, zoomIn, zoomOut } = zoom;
  const canEditDescription = Boolean(onEditDescription);
  const { url: resolvedPhotoUrl } = useAuthenticatedStorageUrl({
    storagePath: photo?.storagePath,
    fallbackUrl: photo?.downloadUrl,
    loadBlob: woundCareStorageService.loadBlob,
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Reset state only when switching to a different photo (not when another photo is deleted/reordered)
  if (useChangedOnRender([photo?.id])) {
    setImageLoaded(false);
    setIsEditingDesc(false);
    setIsSavingDesc(false);
    setDescError(null);
  }
  // If the episode turns read-only (e.g. admission time changed), close the editor so no dead Save button remains.
  if (useChangedOnRender([canEditDescription]) && !canEditDescription) {
    setIsEditingDesc(false);
    setIsSavingDesc(false);
  }
  useEffect(() => {
    editSessionRef.current += 1;
    isSavingDescRef.current = false;
    resetZoom();
  }, [photo?.id, resetZoom]);

  useEffect(() => {
    if (isEditingDesc && canEditDescription && !isSavingDesc && descError) {
      descInputRef.current?.focus();
    }
  }, [isEditingDesc, canEditDescription, isSavingDesc, descError]);

  const goNext = useCallback(() => {
    if (hasNext && !zoom.isZoomed) onNavigate(currentIndex + 1);
  }, [hasNext, currentIndex, onNavigate, zoom.isZoomed]);

  const goPrev = useCallback(() => {
    if (hasPrev && !zoom.isZoomed) onNavigate(currentIndex - 1);
  }, [hasPrev, currentIndex, onNavigate, zoom.isZoomed]);

  // Focus on mount
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const handleCancelEditDesc = useCallback(() => {
    if (isSavingDescRef.current) return;
    editSessionRef.current += 1;
    setDescError(null);
    setIsEditingDesc(false);
    dialogRef.current?.focus();
  }, []);

  // Keyboard + focus trap (capture on document so disabling a button in Chromium never lets Escape bubble to parent BaseModal)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      const isTextField =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');

      if (isEditingDesc && canEditDescription) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          handleCancelEditDesc();
          return;
        }
      } else if (!isTextField) {
        switch (e.key) {
          case 'Escape':
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            onClose();
            return;
          case 'ArrowRight':
            goNext();
            return;
          case 'ArrowLeft':
            goPrev();
            return;
          case '+':
          case '=':
            zoomIn();
            return;
          case '-':
            zoomOut();
            return;
          case '0':
            resetZoom();
            return;
        }
      }
      if (e.key !== 'Tab') return;
      const focusable = dialog.querySelectorAll<HTMLElement>(
        'button, a, input, [tabindex]:not([tabindex="-1"])'
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [
    onClose,
    goNext,
    goPrev,
    zoomIn,
    zoomOut,
    resetZoom,
    isEditingDesc,
    canEditDescription,
    handleCancelEditDesc,
  ]);

  // Lock body scroll using ref-counted hook so nested overlays (WoundCareModal) keep their lock
  useScrollLock(Boolean(photo));

  if (!photo) return null;

  const handleSubmitEditDesc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onEditDescription || isSavingDescRef.current) return;

    const sessionId = ++editSessionRef.current;
    isSavingDescRef.current = true;
    setIsSavingDesc(true);
    setDescError(null);

    try {
      const result = await onEditDescription(photo.id, editDesc);
      if (!isMountedRef.current || editSessionRef.current !== sessionId) return;
      if (result.success) {
        setIsEditingDesc(false);
        setDescError(null);
      } else {
        setDescError(result.error || 'No se pudo actualizar la descripción.');
      }
    } catch (unknownError) {
      if (!isMountedRef.current || editSessionRef.current !== sessionId) return;
      setDescError(
        unknownError instanceof Error
          ? unknownError.message
          : 'No se pudo actualizar la descripción.'
      );
    } finally {
      if (editSessionRef.current === sessionId) {
        isSavingDescRef.current = false;
        if (isMountedRef.current) {
          setIsSavingDesc(false);
        }
      }
    }
  };

  const photoAlt = [
    photo.description || 'Foto de curación',
    photo.bodyLocation ? `Ubicación: ${photo.bodyLocation}` : '',
  ]
    .filter(Boolean)
    .join(' — ');

  const lightboxContent = (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="Visor de fotografías de curaciones"
      className="fixed inset-0 bg-black flex flex-col outline-none animate-[fadeIn_200ms_ease-out]"
      style={{ width: '100vw', height: '100vh', zIndex: LAYER_Z_INDEX.modalViewer }}
      onClick={() => {
        if (!zoom.isZoomed) onClose();
      }}
    >
      {/* Top bar */}
      <div
        className="flex items-center justify-between px-3 py-1.5 shrink-0"
        onClick={e => e.stopPropagation()}
      >
        <span className="text-sm text-white/50">
          {currentIndex + 1} / {photos.length}
        </span>
        <div className="flex items-center gap-0.5">
          {/* Zoom controls */}
          <button
            type="button"
            onClick={zoom.zoomIn}
            aria-label="Acercar"
            className="p-2.5 text-white/60 hover:text-white rounded-full hover:bg-white/10 transition-colors"
          >
            <ZoomIn className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={zoom.zoomOut}
            aria-label="Alejar"
            disabled={!zoom.isZoomed}
            className="p-2.5 text-white/60 hover:text-white disabled:text-white/20 rounded-full hover:bg-white/10 transition-colors"
          >
            <ZoomOut className="w-5 h-5" />
          </button>
          {zoom.isZoomed && (
            <button
              type="button"
              onClick={zoom.reset}
              aria-label="Restablecer zoom"
              className="p-2.5 text-white/60 hover:text-white rounded-full hover:bg-white/10 transition-colors"
            >
              <RotateCcw className="w-5 h-5" />
            </button>
          )}
          <span className="text-[10px] text-white/30 mx-1 w-8 text-center">
            {zoom.scale > 1 ? `${zoom.scale.toFixed(1)}×` : ''}
          </span>
          {/* Download */}
          <a
            href={resolvedPhotoUrl || undefined}
            download={`curacion-${photo.id}.webp`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Descargar foto"
            aria-disabled={!resolvedPhotoUrl}
            className={`p-2.5 text-white/60 hover:text-white rounded-full hover:bg-white/10 transition-colors ${!resolvedPhotoUrl ? 'pointer-events-none opacity-40' : ''}`}
          >
            <Download className="w-5 h-5" />
          </a>
          {/* Close */}
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="p-2.5 text-white/60 hover:text-white rounded-full hover:bg-white/10 transition-colors"
          >
            <X className="w-6 h-6" />
          </button>
        </div>
      </div>

      {/* Image area */}
      <div
        className="flex-1 relative flex items-center justify-center min-h-0 overflow-hidden touch-none"
        onClick={e => e.stopPropagation()}
        {...zoom.handlers}
      >
        {/* Nav arrows (hidden when zoomed) */}
        {hasPrev && !zoom.isZoomed && (
          <button
            type="button"
            onClick={goPrev}
            aria-label="Foto anterior"
            className="absolute left-2 sm:left-6 z-10 p-3 text-white/60 hover:text-white bg-black/30 hover:bg-black/60 rounded-full transition-colors touch-manipulation"
          >
            <ChevronLeft className="w-8 h-8" />
          </button>
        )}

        {/* Loading spinner */}
        {!imageLoaded && (
          <div className="absolute inset-0 flex items-center justify-center z-0">
            <div className="w-10 h-10 border-2 border-white/20 border-t-white/70 rounded-full animate-spin" />
          </div>
        )}

        {/* Photo */}
        <img
          src={resolvedPhotoUrl || undefined}
          alt={photoAlt}
          className={`max-w-[95vw] max-h-[calc(100vh-100px)] object-contain select-none transition-opacity duration-300 ${imageLoaded ? 'opacity-100' : 'opacity-0'}`}
          style={zoom.style}
          draggable={false}
          onLoad={() => setImageLoaded(true)}
          onDoubleClick={() => {
            if (zoom.isZoomed) zoom.reset();
            else zoom.zoomIn();
          }}
        />

        {hasNext && !zoom.isZoomed && (
          <button
            type="button"
            onClick={goNext}
            aria-label="Foto siguiente"
            className="absolute right-2 sm:right-6 z-10 p-3 text-white/60 hover:text-white bg-black/30 hover:bg-black/60 rounded-full transition-colors touch-manipulation"
          >
            <ChevronRight className="w-8 h-8" />
          </button>
        )}
      </div>

      {/* Info bar */}
      <div
        className="w-full px-4 py-2 text-white shrink-0 bg-gradient-to-t from-black/80 to-transparent"
        onClick={e => e.stopPropagation()}
      >
        {/* Editable description */}
        <div className="mb-0.5 min-h-[20px]">
          {isEditingDesc && canEditDescription ? (
            <form className="flex items-center gap-1.5" onSubmit={handleSubmitEditDesc}>
              <input
                ref={descInputRef}
                type="text"
                value={editDesc}
                onChange={e => {
                  setEditDesc(e.target.value);
                  if (descError) setDescError(null);
                }}
                autoFocus
                disabled={isSavingDesc}
                placeholder="Agregar descripción..."
                className="flex-1 bg-white/10 text-white text-sm px-2 py-1 rounded border border-white/20 outline-none focus:border-white/50 disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isSavingDesc}
                className="p-1.5 text-emerald-400 hover:text-emerald-300 disabled:opacity-40 transition-colors"
                aria-label="Guardar descripción"
              >
                <Check className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={isSavingDesc}
                onClick={handleCancelEditDesc}
                className="p-1.5 text-white/50 hover:text-white disabled:opacity-40 transition-colors"
                aria-label="Cancelar edición de descripción"
              >
                <X className="w-4 h-4" />
              </button>
            </form>
          ) : (
            <div className="flex items-start gap-1.5">
              <p className="text-sm font-medium flex-1">
                {photo.description || <span className="text-white/30 italic">Sin descripción</span>}
              </p>
              {canEditDescription && (
                <button
                  type="button"
                  onClick={() => {
                    setEditDesc(photo.description || '');
                    setDescError(null);
                    setIsEditingDesc(true);
                  }}
                  className="p-1.5 text-white/40 hover:text-white/70 transition-colors shrink-0"
                  aria-label="Editar descripción"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}
          {descError && (
            <p role="alert" className="mt-1 text-xs text-rose-300">
              {descError}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-white/50">
          <span className="inline-flex items-center gap-1 text-white/70 font-medium">
            <Camera className="w-3 h-3" />
            Curación: {formatTakenDate(photo)}
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="w-3 h-3" />
            Subida: {formatDateTimeCL(photo.uploadedAt)}
          </span>
          {photo.bodyLocation && (
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3 h-3" />
              {photo.bodyLocation}
            </span>
          )}
          <span className="inline-flex items-center gap-1">
            <User className="w-3 h-3" />
            {photo.uploadedBy.displayName}
          </span>
          <span className="inline-flex items-center gap-1 text-white/30">
            <Weight className="w-3 h-3" />
            {formatFileSize(photo.compressedFileSize)}
            {photo.originalFileSize > 0 && (
              <span className="text-white/20">
                ({formatCompressionRatio(photo.originalFileSize, photo.compressedFileSize)})
              </span>
            )}
          </span>
        </div>
      </div>
    </div>
  );

  return createPortal(lightboxContent, document.body);
};
