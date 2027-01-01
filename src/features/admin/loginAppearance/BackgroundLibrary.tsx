import { useRef, useState } from 'react';
import { Check, Pencil, Trash2, Upload } from 'lucide-react';
import { landscapes } from '@/shared/loginAppearance/model';
import type { Appearance, Images } from './appearanceStore';
import { maxAssets, maxEncodedImageLength } from './appearanceStore';

async function convert(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 15000000) {
    throw new Error('Elige un archivo JPG, PNG o WebP de hasta 15 MB.');
  }
  const photo = await createImageBitmap(file);
  const canvas = document.createElement('canvas');

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No se pudo preparar la imagen.');
  try {
    for (const edge of [1920, 1600, 1280, 960]) {
      const factor = Math.min(1, edge / Math.max(photo.width, photo.height));
      canvas.width = Math.max(1, Math.round(photo.width * factor));
      canvas.height = Math.max(1, Math.round(photo.height * factor));
      ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.88, 0.77, 0.65]) {
        const src = canvas.toDataURL('image/webp', quality);
        if (src.startsWith('data:image/webp;base64,') && src.length <= maxEncodedImageLength)
          return src;
      }
    }
  } finally {
    photo.close();
  }
  throw new Error('La imagen es demasiado compleja. Prueba con una resolución menor.');
}

interface Props {
  data: Appearance;
  images: Images;
  selected: string;
  onSelect: (id: string) => void;
  onUpload: (asset: Appearance['assets'][number], src: string) => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
  onBusy: (busy: boolean) => void;
  onError: (message: string) => void;
}

export function BackgroundLibrary({
  data,
  images,
  selected,
  onSelect,
  onUpload,
  onRename,
  onRemove,
  onBusy,
  onError,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState('');
  const items = [...landscapes, ...data.assets.map(asset => ({ ...asset, src: images[asset.id] }))];
  async function upload(file: File) {
    onBusy(true);
    try {
      const src = await convert(file);
      const name =
        file.name
          .replace(/\.[^.]+$/, '')
          .trim()
          .slice(0, 48) || 'Imagen';
      onUpload({ id: crypto.randomUUID().replaceAll('-', ''), name }, src);
    } catch (error) {
      onError(error instanceof Error ? error.message : 'No se pudo abrir la imagen.');
    } finally {
      onBusy(false);
    }
  }
  return (
    <section>
      <div className="mb-3 flex items-center justify-between border-b border-slate-200 pb-3">
        <h2>Fondos</h2>
        <input
          ref={input}
          type="file"
          hidden
          accept="image/jpeg,image/png,image/webp"
          aria-label="Archivo de imagen"
          onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void upload(file);
          }}
        />
        <button
          type="button"
          className="outline"
          disabled={data.assets.length >= maxAssets}
          onClick={() => input.current?.click()}
        >
          <Upload size={16} /> Subir imagen
        </button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {items.map(({ id, name, src }) => (
          <div key={id} className="min-w-0">
            <button
              className="thumbnail"
              aria-pressed={id === selected}
              onClick={() => onSelect(id)}
            >
              {src && (
                <img
                  src={src}
                  alt=""
                  loading="lazy"
                  className="absolute inset-0 h-full w-full object-cover"
                />
              )}
              <span className="relative truncate rounded-md bg-white/95 px-2 py-1 text-xs text-slate-900">
                {name}
              </span>
              {selected === id && (
                <Check
                  size={20}
                  className="relative shrink-0 rounded-full bg-teal-700 p-0.5 text-white ring-2 ring-white"
                />
              )}
            </button>
            {data.assets.some(item => item.id === id) && (
              <div className="mt-1 flex justify-end gap-1">
                {editing === id ? (
                  <input
                    autoFocus
                    aria-label="Nombre del fondo"
                    maxLength={48}
                    defaultValue={name}
                    onKeyDown={event => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      if (event.key === 'Escape') setEditing('');
                    }}
                    onBlur={event => {
                      onRename(id, event.currentTarget.value.trim() || name);
                      setEditing('');
                    }}
                  />
                ) : (
                  <>
                    <button aria-label={'Renombrar ' + name} onClick={() => setEditing(id)}>
                      <Pencil size={14} />
                    </button>
                    <button aria-label={'Eliminar ' + name} onClick={() => onRemove(id)}>
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-slate-500">
        JPG, PNG o WebP · Hasta 15 MB · {data.assets.length} de {maxAssets} imágenes propias
      </p>
    </section>
  );
}
