import React from 'react';
import { useStorageImage } from '@/hooks/useStorageImage';
import { ArrowDown, ArrowUp, ImagePlus, Plus, Trash2 } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { ReminderLinkComposer } from '@/features/reminders/components/admin/ReminderLinkComposer';
import type { ReminderTabImageChange } from '@/features/reminders/controllers/reminderAdminSaveController';
import {
  buildReminderTabId,
  REMINDER_DEFAULT_MAIN_TAB_LABEL,
  REMINDER_TAB_TITLE_MAX_LENGTH,
  REMINDER_TABS_MAX,
} from '@/features/reminders/domain/reminderTabs';
import {
  REMINDER_MESSAGE_MAX_LENGTH,
  type ReminderTabDraftInput,
} from '@/features/reminders/domain/reminderValidation';

/** Vista previa local de un archivo aún no subido; la URL se libera al cambiar el archivo. */
const useImageFilePreviewUrl = (file: File | null): string => {
  const [preview, setPreview] = React.useState<{ file: File; url: string } | null>(null);

  React.useEffect(() => {
    if (!file || typeof URL.createObjectURL !== 'function') return undefined;
    const url = URL.createObjectURL(file);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the preview follows the blob URL this effect creates and revokes
    setPreview({ file, url });
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  return file && preview?.file === file ? preview.url : '';
};

interface ReminderTabEditorRowProps {
  tab: ReminderTabDraftInput;
  position: number;
  isFirst: boolean;
  isLast: boolean;
  imageChange: ReminderTabImageChange;
  onChange: (patch: Partial<Pick<ReminderTabDraftInput, 'title' | 'message'>>) => void;
  onImageChange: (change: ReminderTabImageChange) => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}

const ReminderTabEditorRow: React.FC<ReminderTabEditorRowProps> = ({
  tab,
  position,
  isFirst,
  isLast,
  imageChange,
  onChange,
  onImageChange,
  onMove,
  onRemove,
}) => {
  const imageFile = imageChange.imageFile ?? null;
  const imageRemoved = Boolean(imageChange.removeImage);
  const savedImageUrl = tab.imageUrl ?? '';
  const filePreviewUrl = useImageFilePreviewUrl(imageFile);
  const preview = useStorageImage(
    imageFile ? filePreviewUrl : imageRemoved ? '' : savedImageUrl,
    'reminders'
  );
  const hasImage = Boolean(imageFile) || (Boolean(savedImageUrl) && !imageRemoved);
  const messageTextareaRef = React.useRef<HTMLTextAreaElement>(null);

  return (
    <li className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-500">Pestaña {position}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onMove(-1)}
            disabled={isFirst}
            aria-label={`Subir pestaña ${position}`}
            title="Subir"
            className={buttonClassName('ghost', 'icon')}
          >
            <ArrowUp size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onMove(1)}
            disabled={isLast}
            aria-label={`Bajar pestaña ${position}`}
            title="Bajar"
            className={buttonClassName('ghost', 'icon')}
          >
            <ArrowDown size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Eliminar pestaña ${position}`}
            title="Eliminar pestaña"
            className={buttonClassName('ghost', 'icon', 'text-rose-600')}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <input
        value={tab.title}
        maxLength={REMINDER_TAB_TITLE_MAX_LENGTH}
        placeholder="Título de la pestaña"
        aria-label={`Título de la pestaña ${position}`}
        onChange={event => onChange({ title: event.target.value })}
        className="hhr-field"
      />
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-end">
          <ReminderLinkComposer
            message={tab.message}
            textareaRef={messageTextareaRef}
            scopeLabel={`pestaña ${position}`}
            onChangeMessage={nextMessage => onChange({ message: nextMessage })}
          />
        </div>
        <textarea
          ref={messageTextareaRef}
          value={tab.message}
          rows={3}
          maxLength={REMINDER_MESSAGE_MAX_LENGTH}
          placeholder="Mensaje (opcional si la pestaña lleva imagen)"
          aria-label={`Mensaje de la pestaña ${position}`}
          onChange={event => onChange({ message: event.target.value })}
          className="hhr-field"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-600 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-sky-600">
          <ImagePlus size={14} aria-hidden="true" className="shrink-0" />
          <span className="truncate">
            {imageFile ? imageFile.name : hasImage ? 'Cambiar imagen' : 'Agregar imagen'}
          </span>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            aria-label={`Imagen de la pestaña ${position}`}
            onChange={event => {
              const file = event.target.files?.[0];
              // Permite volver a elegir el mismo archivo después de quitarlo.
              event.target.value = '';
              if (file) onImageChange({ imageFile: file, removeImage: imageRemoved });
            }}
          />
        </label>
        {hasImage && (
          <button
            type="button"
            onClick={() => onImageChange({ imageFile: null, removeImage: Boolean(savedImageUrl) })}
            aria-label={`Quitar imagen de la pestaña ${position}`}
            className={buttonClassName('ghost', 'xs')}
          >
            Quitar imagen
          </button>
        )}
        {!hasImage && imageRemoved && (
          <button
            type="button"
            onClick={() => onImageChange({ imageFile: null, removeImage: false })}
            aria-label={`Restaurar imagen de la pestaña ${position}`}
            className={buttonClassName('ghost', 'xs')}
          >
            Restaurar imagen
          </button>
        )}
      </div>

      {preview.failed && (
        <button type="button" onClick={preview.retry}>
          Reintentar vista previa
        </button>
      )}
      {preview.url && (
        <img
          src={preview.url}
          alt={`Vista previa de la pestaña ${position}`}
          className="max-h-44 w-full rounded-lg border border-slate-100 bg-slate-50 object-contain"
        />
      )}
    </li>
  );
};

interface ReminderTabsEditorProps {
  tabs: ReminderTabDraftInput[];
  mainTabLabel: string;
  tabImages: Record<string, ReminderTabImageChange>;
  onTabsChange: (tabs: ReminderTabDraftInput[]) => void;
  onMainTabLabelChange: (label: string) => void;
  onTabImageChange: (tabId: string, change: ReminderTabImageChange) => void;
}

/** Editor compacto de las pestañas adicionales de un aviso avanzado. */
export const ReminderTabsEditor: React.FC<ReminderTabsEditorProps> = ({
  tabs,
  mainTabLabel,
  tabImages,
  onTabsChange,
  onMainTabLabelChange,
  onTabImageChange,
}) => {
  const mainTabLabelId = React.useId();
  const canAddTab = tabs.length < REMINDER_TABS_MAX;

  const moveTab = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    const moved = tabs[index];
    const swapped = tabs[target];
    if (!moved || !swapped) return;
    const next = [...tabs];
    next[index] = swapped;
    next[target] = moved;
    onTabsChange(next);
  };

  return (
    <section className="space-y-3 rounded-xl border border-slate-100 bg-slate-50/80 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold text-slate-600">
            Pestañas adicionales (aviso avanzado)
          </p>
          <p className="text-xs text-slate-500">
            Opcional. El título, mensaje e imagen de arriba forman la primera pestaña.
          </p>
        </div>
        <button
          type="button"
          disabled={!canAddTab}
          onClick={() =>
            onTabsChange([...tabs, { id: buildReminderTabId(), title: '', message: '' }])
          }
          title={canAddTab ? undefined : `Máximo ${REMINDER_TABS_MAX} pestañas adicionales`}
          className={buttonClassName('secondary', 'xs')}
        >
          <Plus size={13} aria-hidden="true" />
          Agregar pestaña
          {tabs.length > 0 && (
            <span className="font-normal text-slate-500">
              {tabs.length}/{REMINDER_TABS_MAX}
            </span>
          )}
        </button>
      </div>

      {tabs.length > 0 && (
        <>
          <div>
            <label
              htmlFor={mainTabLabelId}
              className="mb-1.5 block text-xs font-semibold text-slate-600"
            >
              Nombre de la primera pestaña
            </label>
            <input
              id={mainTabLabelId}
              value={mainTabLabel}
              maxLength={REMINDER_TAB_TITLE_MAX_LENGTH}
              placeholder={REMINDER_DEFAULT_MAIN_TAB_LABEL}
              onChange={event => onMainTabLabelChange(event.target.value)}
              className="hhr-field"
            />
          </div>
          <ul className="space-y-2">
            {tabs.map((tab, index) => (
              <ReminderTabEditorRow
                key={tab.id}
                tab={tab}
                position={index + 2}
                isFirst={index === 0}
                isLast={index === tabs.length - 1}
                imageChange={tabImages[tab.id] ?? {}}
                onChange={patch =>
                  onTabsChange(
                    tabs.map(item => (item.id === tab.id ? { ...item, ...patch } : item))
                  )
                }
                onImageChange={change => onTabImageChange(tab.id, change)}
                onMove={offset => moveTab(index, offset)}
                onRemove={() => onTabsChange(tabs.filter(item => item.id !== tab.id))}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
};
