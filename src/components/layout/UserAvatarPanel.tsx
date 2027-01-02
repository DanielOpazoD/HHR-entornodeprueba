import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { ModalFooter } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { USER_AVATAR_PRESETS } from '@/services/user-profile/userAvatarPresets';
import { canvasToBlobOrThrow } from '@/utils/canvasToBlob';

export interface AvatarSourceSize {
  width: number;
  height: number;
}

export interface AvatarCropRect {
  sourceX: number;
  sourceY: number;
  sourceSize: number;
}

const AVATAR_OUTPUT_SIZE = 512;

export const calculateCenteredAvatarCrop = ({
  width,
  height,
}: AvatarSourceSize): AvatarCropRect => {
  const sourceSize = Math.min(width, height);
  return {
    sourceX: Math.max(0, Math.round((width - sourceSize) / 2)),
    sourceY: Math.max(0, Math.round((height - sourceSize) / 2)),
    sourceSize,
  };
};

const loadImage = async (objectUrl: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('No se pudo preparar la imagen seleccionada.'));
    image.src = objectUrl;
  });

const canvasToBlob = (canvas: HTMLCanvasElement, type: string): Promise<Blob> =>
  canvasToBlobOrThrow(canvas, type, 0.9, 'No se pudo recortar la imagen seleccionada.');

export const createCenteredAvatarFile = async (file: File): Promise<File> => {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(objectUrl);
    const crop = calculateCenteredAvatarCrop({
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
    });
    const canvas = document.createElement('canvas');
    canvas.width = AVATAR_OUTPUT_SIZE;
    canvas.height = AVATAR_OUTPUT_SIZE;
    const context = canvas.getContext('2d');
    if (!context) {
      return file;
    }

    context.drawImage(
      image,
      crop.sourceX,
      crop.sourceY,
      crop.sourceSize,
      crop.sourceSize,
      0,
      0,
      AVATAR_OUTPUT_SIZE,
      AVATAR_OUTPUT_SIZE
    );

    const outputType = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const blob = await canvasToBlob(canvas, outputType);
    const extension = outputType === 'image/png' ? 'png' : 'jpg';
    return new File([blob], `avatar.${extension}`, { type: outputType });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
};

/** What the navbar's avatar profile lets «Mi cuenta» do; the navbar owns the profile itself. */
export interface UserAvatarActions {
  isSaving?: boolean;
  onUpload: (file: File) => Promise<void>;
  onSelectPreset: (presetId: string) => Promise<void>;
  onRemove: () => Promise<void>;
}

interface UserAvatarPanelProps extends UserAvatarActions {
  /** The visible account name; never the internal login alias of a private account. */
  userLabel: string;
  avatarUrl?: string | null;
  onClose: () => void;
  prepareAvatarFile?: (file: File) => Promise<File>;
}

const resolveInitial = (label: string): string => label.trim().charAt(0).toUpperCase() || 'U';

export const UserAvatarPanel: React.FC<UserAvatarPanelProps> = ({
  userLabel,
  avatarUrl,
  isSaving = false,
  onClose,
  onUpload,
  onSelectPreset,
  onRemove,
  prepareAvatarFile = createCenteredAvatarFile,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const isMountedRef = useRef(true);
  const preparationRequestIdRef = useRef(0);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPreparing, setIsPreparing] = useState(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      preparationRequestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const handleSelectFile = async (file: File | null) => {
    const requestId = ++preparationRequestIdRef.current;
    setError(null);
    setSelectedPresetId(null);
    if (!file) {
      setIsPreparing(false);
      setSelectedFile(null);
      setPreviewUrl(null);
      return;
    }

    setIsPreparing(true);
    try {
      const avatarFile = await prepareAvatarFile(file);
      if (!isMountedRef.current || preparationRequestIdRef.current !== requestId) {
        return;
      }
      setSelectedFile(avatarFile);
      setPreviewUrl(URL.createObjectURL(avatarFile));
    } catch (preparationError) {
      if (!isMountedRef.current || preparationRequestIdRef.current !== requestId) {
        return;
      }
      setSelectedFile(file);
      setPreviewUrl(URL.createObjectURL(file));
      setError(
        preparationError instanceof Error
          ? preparationError.message
          : 'No se pudo recortar la imagen seleccionada.'
      );
    } finally {
      if (isMountedRef.current && preparationRequestIdRef.current === requestId) {
        setIsPreparing(false);
      }
    }
  };

  const clearSelection = () => {
    preparationRequestIdRef.current += 1;
    setIsPreparing(false);
    setPreviewUrl(null);
    setSelectedFile(null);
    setSelectedPresetId(null);
    setError(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  const handleSelectPreset = (presetId: string) => {
    clearSelection();
    setSelectedPresetId(presetId);
  };

  const selectedPreset = USER_AVATAR_PRESETS.find(preset => preset.id === selectedPresetId);
  const visibleAvatarUrl = selectedPreset?.url || previewUrl || avatarUrl || null;

  const handleSave = async () => {
    if (!selectedFile && !selectedPresetId) return;
    setError(null);
    try {
      if (selectedPresetId) await onSelectPreset(selectedPresetId);
      else if (selectedFile) await onUpload(selectedFile);
      if (!isMountedRef.current) return;
      clearSelection();
      onClose();
    } catch (uploadError) {
      if (!isMountedRef.current) return;
      setError(uploadError instanceof Error ? uploadError.message : 'No se pudo guardar la foto.');
    }
  };

  const handleRemove = async () => {
    setError(null);
    try {
      await onRemove();
      if (!isMountedRef.current) return;
      clearSelection();
      onClose();
    } catch (removeError) {
      if (!isMountedRef.current) return;
      setError(removeError instanceof Error ? removeError.message : 'No se pudo eliminar la foto.');
    }
  };

  return (
    <div className="space-y-4" data-testid="user-avatar-panel">
      <div className="flex items-center gap-3">
        <div className="size-20 shrink-0 overflow-hidden rounded-full border border-slate-200 bg-slate-100">
          {visibleAvatarUrl ? (
            <img
              src={visibleAvatarUrl}
              alt={`Foto de perfil de ${userLabel}`}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-3xl font-semibold text-slate-500">
              {resolveInitial(userLabel)}
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <p className="truncate text-sm font-semibold text-slate-800">{userLabel}</p>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={isPreparing || isSaving}
            className={buttonClassName('outline', 'sm')}
          >
            <ImagePlus size={14} aria-hidden="true" />
            {isPreparing ? 'Preparando…' : 'Elegir imagen'}
          </button>
        </div>
      </div>

      <div>
        <p className="mb-2 text-xs font-medium text-slate-600">O elige un ícono</p>
        <div className="grid grid-cols-6 gap-2" role="group" aria-label="Íconos disponibles">
          {USER_AVATAR_PRESETS.map(preset => (
            <button
              key={preset.id}
              type="button"
              aria-label={preset.label}
              aria-pressed={selectedPresetId === preset.id}
              title={preset.label}
              disabled={isSaving}
              onClick={() => handleSelectPreset(preset.id)}
              className={clsx(
                'aspect-square overflow-hidden rounded-full border-2 transition-colors',
                selectedPresetId === preset.id
                  ? 'border-slate-900'
                  : 'border-transparent hover:border-slate-300'
              )}
            >
              <img src={preset.url} alt="" className="h-full w-full" />
            </button>
          ))}
        </div>
      </div>

      <input
        id="user-avatar-upload-input"
        name="userAvatarFile"
        aria-label="Seleccionar imagen de perfil"
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/*"
        className="hidden"
        onChange={event => {
          void handleSelectFile(event.target.files?.[0] || null);
        }}
      />

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
        >
          {error}
        </div>
      )}

      <ModalFooter
        onCancel={onClose}
        cancelLabel="Cerrar"
        cancelDisabled={isSaving}
        start={
          <button
            type="button"
            onClick={handleRemove}
            disabled={!avatarUrl || isSaving}
            className={buttonClassName('ghost', 'sm', 'text-red-600')}
          >
            <Trash2 size={14} aria-hidden="true" />
            Quitar foto
          </button>
        }
      >
        <button
          type="button"
          onClick={handleSave}
          disabled={(!selectedFile && !selectedPresetId) || isSaving || isPreparing}
          className={buttonClassName('primary')}
        >
          {isSaving ? 'Guardando…' : 'Guardar'}
        </button>
      </ModalFooter>
    </div>
  );
};
