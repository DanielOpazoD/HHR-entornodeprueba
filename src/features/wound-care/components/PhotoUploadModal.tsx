import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Camera, Upload, Calendar } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import type { EpisodeContext } from '@/features/wound-care/use-cases/woundCareUseCases';
import type { WoundCarePhoto } from '@/features/wound-care/types/woundCare';
import { useWoundCareUpload } from '../hooks/useWoundCareUpload';
import { BODY_LOCATION_OPTIONS } from '../domain/woundCareValidation';
import {
  formatFileSize,
  formatReadonlyUploadDateTime,
  toClinicalDatetimeLocalValue,
  toClinicalEventIso,
} from '../controllers/photoUploadController';

const photoUploadCompletionListeners = new Set<
  (event: { patientRut: string; episodeKey: string; photo?: WoundCarePhoto }) => void
>();

export const subscribePhotoUploadCompletions = (
  listener: (event: { patientRut: string; episodeKey: string; photo?: WoundCarePhoto }) => void
): (() => void) => {
  photoUploadCompletionListeners.add(listener);
  return () => {
    photoUploadCompletionListeners.delete(listener);
  };
};

interface PhotoUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUploaded?: (photo?: WoundCarePhoto) => boolean | void;
  file: File | null;
  draftEpisodeKey?: string;
  episodeContext: EpisodeContext;
}

export const PhotoUploadModal: React.FC<PhotoUploadModalProps> = ({
  isOpen,
  onClose,
  onUploaded,
  file,
  draftEpisodeKey,
  episodeContext,
}) => {
  const isMountedRef = useRef(true);
  const isSubmittingRef = useRef(false);
  const activePatientRutRef = useRef(episodeContext.patientRut);
  const [description, setDescription] = useState('');
  const [bodyLocation, setBodyLocation] = useState('');
  const [eventDateTime, setEventDateTime] = useState(() => toClinicalDatetimeLocalValue());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { uploadPhoto, cancelPendingRetries, isUploading, progress } = useWoundCareUpload();
  const isBusy = isUploading || isSubmitting;
  const isEpisodeMismatch = Boolean(
    draftEpisodeKey && draftEpisodeKey !== episodeContext.episodeKey
  );
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activePatientRutRef.current = episodeContext.patientRut;
  }, [episodeContext.patientRut]);

  const updatePreview = useCallback((f: File | null) => {
    setPreviewUrl(prev => {
      if (prev) URL.revokeObjectURL(prev);
      return f ? URL.createObjectURL(f) : null;
    });
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the preview owns the blob URL it creates and revokes
    updatePreview(file);
    return () =>
      setPreviewUrl(prev => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
  }, [file, updatePreview]);

  const handleClose = useCallback(() => {
    cancelPendingRetries?.();
    setDescription('');
    setBodyLocation('');
    setEventDateTime(toClinicalDatetimeLocalValue());
    setError(null);
    onClose();
  }, [cancelPendingRetries, onClose]);

  useEffect(() => {
    if (isEpisodeMismatch && !isSubmittingRef.current) {
      handleClose();
    }
  }, [isEpisodeMismatch, handleClose]);

  const handleUpload = async () => {
    if (!file || isSubmittingRef.current || isEpisodeMismatch) return;

    const requestEpisodeContext = episodeContext;
    const requestPatientRut = requestEpisodeContext.patientRut;
    const requestEpisodeKey = requestEpisodeContext.episodeKey;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setError(null);
    try {
      const result = await uploadPhoto(file, requestEpisodeContext, {
        description: description.trim() || undefined,
        bodyLocation: bodyLocation || undefined,
        takenAt: toClinicalEventIso(eventDateTime),
      });

      if (result.success) {
        const handledByParent =
          activePatientRutRef.current === requestPatientRut &&
          onUploaded?.(result.data ?? undefined) === true;
        if (!handledByParent) {
          for (const listener of photoUploadCompletionListeners) {
            listener({
              patientRut: requestPatientRut,
              episodeKey: requestEpisodeKey,
              photo: result.data ?? undefined,
            });
          }
        }
        if (isMountedRef.current) {
          handleClose();
        }
      } else if (isMountedRef.current && activePatientRutRef.current === requestPatientRut) {
        setError(result.error || 'Error al subir la fotografía.');
      }
    } catch (unknownError) {
      if (!isMountedRef.current || activePatientRutRef.current !== requestPatientRut) return;
      setError(
        unknownError instanceof Error ? unknownError.message : 'Error al subir la fotografía.'
      );
    } finally {
      isSubmittingRef.current = false;
      if (isMountedRef.current) {
        setIsSubmitting(false);
      }
    }
  };

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={handleClose}
      title="Subir Foto de Curación"
      icon={<Camera className="w-5 h-5" />}
      size="md"
    >
      <div className="space-y-4">
        {/* Image preview + file info */}
        {previewUrl && (
          <div className="space-y-1.5">
            <div className="rounded-lg overflow-hidden bg-slate-100">
              <img src={previewUrl} alt="Vista previa" className="w-full max-h-64 object-contain" />
            </div>
            {file && (
              <p className="text-xs text-slate-400">
                {formatFileSize(file.size)} — se comprimirá automáticamente
              </p>
            )}
          </div>
        )}

        <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            Fecha de subida
          </p>
          <p className="text-sm text-slate-700">{formatReadonlyUploadDateTime()}</p>
        </div>

        {/* Event datetime picker */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            <Calendar className="w-3.5 h-3.5 inline mr-1" />
            Fecha del evento clínico
          </label>
          <input
            type="datetime-local"
            value={eventDateTime}
            disabled={isBusy}
            onChange={e => setEventDateTime(e.target.value)}
            max={toClinicalDatetimeLocalValue()}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 disabled:bg-slate-100 disabled:text-slate-400"
          />
          <p className="mt-1 text-xs text-slate-400">
            Use esta fecha si la curación fue realizada antes de subir la foto.
          </p>
        </div>

        {/* Body location */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            Ubicación corporal
          </label>
          <select
            value={bodyLocation}
            disabled={isBusy}
            onChange={e => setBodyLocation(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 disabled:bg-slate-100 disabled:text-slate-400"
          >
            <option value="">Seleccionar...</option>
            {BODY_LOCATION_OPTIONS.map(option => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </div>

        {/* Description */}
        <div>
          <label className="block text-sm font-medium text-slate-700 mb-1">
            Descripción (opcional)
          </label>
          <textarea
            value={description}
            disabled={isBusy}
            onChange={e => setDescription(e.target.value)}
            placeholder="Ej: Curación de herida operatoria, día 3 post-op..."
            rows={2}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:ring-2 focus:ring-sky-500 focus:border-sky-500 resize-none disabled:bg-slate-100 disabled:text-slate-400"
          />
        </div>

        {/* Progress */}
        {isUploading && (
          <div className="space-y-1.5">
            <div className="flex justify-between text-xs text-slate-500">
              <span>{progress?.message}</span>
            </div>
            <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-sky-500 rounded-full animate-pulse"
                style={{ width: '100%' }}
              />
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700"
          >
            {error}
          </div>
        )}

        {/* Actions */}
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleUpload}
            disabled={!file || isBusy || isEpisodeMismatch}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-sky-600 hover:bg-sky-700 disabled:bg-slate-300 disabled:text-white/50 disabled:cursor-not-allowed rounded-lg transition-colors"
          >
            <Upload className="w-4 h-4" />
            {isBusy ? 'Subiendo...' : 'Subir fotografía'}
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
