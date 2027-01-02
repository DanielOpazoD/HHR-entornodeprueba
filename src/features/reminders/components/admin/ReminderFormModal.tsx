import React from 'react';
import { useStorageImage } from '@/hooks/useStorageImage';
import { BellRing, ImagePlus } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import type { Reminder } from '@/types/reminders';
import type { ReminderDraftInput } from '@/features/reminders/domain/reminderValidation';
import {
  REMINDER_ROLE_OPTIONS,
  REMINDER_SHIFT_OPTIONS,
  REMINDER_TYPE_LABELS,
  DEFAULT_REMINDER_TARGET_ROLES,
} from '@/features/reminders/domain/reminderUiOptions';
import {
  REMINDER_INDEFINITE_END_DATE,
  isIndefiniteReminder,
} from '@/features/reminders/domain/reminderValidity';
import { ReminderTabsEditor } from '@/features/reminders/components/admin/ReminderTabsEditor';
import { ReminderLinkComposer } from '@/features/reminders/components/admin/ReminderLinkComposer';
import type { ReminderTabImageChange } from '@/features/reminders/controllers/reminderAdminSaveController';
import type { ReminderAdminSubmission } from '@/features/reminders/hooks/useReminderAdmin';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

const buildInitialDraft = (reminder?: Reminder | null): ReminderDraftInput => ({
  title: reminder?.title ?? '',
  message: reminder?.message ?? '',
  imageUrl: reminder?.imageUrl ?? '',
  mainTabLabel: reminder?.mainTabLabel ?? '',
  tabs: (reminder?.tabs ?? []).map(tab => ({
    id: tab.id,
    title: tab.title,
    message: tab.message,
    imageUrl: tab.imageUrl,
  })),
  type: reminder?.type ?? 'info',
  targetRoles: reminder?.targetRoles ?? [...DEFAULT_REMINDER_TARGET_ROLES],
  targetShifts: reminder?.targetShifts ?? ['day', 'night'],
  startDate: reminder?.startDate ?? getTodayISO(),
  endDate: reminder?.endDate ?? getTodayISO(),
  priority: reminder?.priority ?? 2,
  isActive: reminder?.isActive ?? true,
});

interface ReminderFormModalProps {
  isOpen: boolean;
  reminder?: Reminder | null;
  processing: boolean;
  onClose: () => void;
  onSubmit: (submission: ReminderAdminSubmission) => Promise<boolean>;
}

export const ReminderFormModal: React.FC<ReminderFormModalProps> = ({
  isOpen,
  reminder,
  processing,
  onClose,
  onSubmit,
}) => {
  const [draft, setDraft] = React.useState<ReminderDraftInput>(() => buildInitialDraft(reminder));
  const [imageFile, setImageFile] = React.useState<File | null>(null);
  const [removeImage, setRemoveImage] = React.useState(false);
  const [tabImages, setTabImages] = React.useState<Record<string, ReminderTabImageChange>>({});
  const [previewImageUrl, setPreviewImageUrl] = React.useState<string>('');
  const preview = useStorageImage(isOpen ? previewImageUrl : '', 'reminders');
  const endDateFieldId = React.useId();
  const messageFieldRef = React.useRef<HTMLTextAreaElement>(null);
  const isIndefinite = isIndefiniteReminder(draft.endDate);

  if (useChangedOnRender([reminder])) {
    setDraft(buildInitialDraft(reminder));
    setImageFile(null);
    setRemoveImage(false);
    setTabImages({});
    setPreviewImageUrl(reminder?.imageUrl ?? '');
  }

  const toggleRole = (role: ReminderDraftInput['targetRoles'][number]) => {
    setDraft(previous => ({
      ...previous,
      targetRoles: previous.targetRoles.includes(role)
        ? previous.targetRoles.filter(item => item !== role)
        : [...previous.targetRoles, role],
    }));
  };

  const toggleShift = (shift: ReminderDraftInput['targetShifts'][number]) => {
    setDraft(previous => ({
      ...previous,
      targetShifts: previous.targetShifts.includes(shift)
        ? previous.targetShifts.filter(item => item !== shift)
        : [...previous.targetShifts, shift],
    }));
  };

  const toggleIndefinite = (indefinite: boolean) => {
    const today = getTodayISO();
    setDraft(previous => ({
      ...previous,
      endDate: indefinite
        ? REMINDER_INDEFINITE_END_DATE
        : previous.startDate > today
          ? previous.startDate
          : today,
    }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const saved = await onSubmit({ draft, imageFile, removeImage, tabImages });
    if (saved) {
      setImageFile(null);
      setRemoveImage(false);
      setTabImages({});
    }
  };

  React.useEffect(() => {
    if (!imageFile) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the preview follows the blob URL this effect creates and revokes
      setPreviewImageUrl(removeImage ? '' : (draft.imageUrl ?? ''));
      return;
    }

    const objectUrl = URL.createObjectURL(imageFile);
    setPreviewImageUrl(objectUrl);

    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [draft.imageUrl, imageFile, removeImage]);

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={reminder ? 'Editar aviso' : 'Nuevo aviso'}
      icon={<BellRing size={20} />}
      headerIconColor="text-sky-600"
      size="3xl"
    >
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">Título</label>
            <input
              required
              maxLength={100}
              value={draft.title}
              onChange={event => setDraft(previous => ({ ...previous, title: event.target.value }))}
              className="hhr-field"
            />
          </div>

          <div className="md:col-span-2">
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <label className="block text-xs font-semibold text-slate-600">Mensaje</label>
              <ReminderLinkComposer
                key={reminder?.id ?? 'new'}
                message={draft.message}
                textareaRef={messageFieldRef}
                onChangeMessage={nextMessage =>
                  setDraft(previous => ({ ...previous, message: nextMessage }))
                }
              />
            </div>
            <textarea
              ref={messageFieldRef}
              required
              rows={5}
              maxLength={2000}
              value={draft.message}
              onChange={event =>
                setDraft(previous => ({ ...previous, message: event.target.value }))
              }
              className="hhr-field"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">Tipo</label>
            <select
              value={draft.type}
              onChange={event =>
                setDraft(previous => ({
                  ...previous,
                  type: event.target.value as ReminderDraftInput['type'],
                }))
              }
              className="hhr-field"
            >
              {Object.entries(REMINDER_TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">Prioridad</label>
            <select
              value={draft.priority}
              onChange={event =>
                setDraft(previous => ({ ...previous, priority: Number(event.target.value) }))
              }
              className="hhr-field"
            >
              <option value={1}>Normal</option>
              <option value={2}>Alta</option>
              <option value={3}>Crítica</option>
            </select>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-600">
              Vigencia desde
            </label>
            <input
              type="date"
              value={draft.startDate}
              onChange={event =>
                setDraft(previous => ({ ...previous, startDate: event.target.value }))
              }
              className="hhr-field"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label
                htmlFor={endDateFieldId}
                className="block text-xs font-semibold text-slate-600"
              >
                Vigencia hasta
              </label>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600">
                <input
                  type="checkbox"
                  checked={isIndefinite}
                  onChange={event => toggleIndefinite(event.target.checked)}
                />
                Vigencia indefinida
              </label>
            </div>
            <input
              id={endDateFieldId}
              type="date"
              value={isIndefinite ? '' : draft.endDate}
              disabled={isIndefinite}
              onChange={event =>
                setDraft(previous => ({ ...previous, endDate: event.target.value }))
              }
              className="hhr-field"
            />
          </div>
        </div>

        <section className="space-y-3 rounded-xl border border-slate-100 bg-slate-50/80 p-4">
          <p className="text-xs font-semibold text-slate-600">Destinatarios por rol</p>
          <div className="flex flex-wrap gap-2">
            {REMINDER_ROLE_OPTIONS.map(option => (
              <button
                key={option.value}
                type="button"
                onClick={() => toggleRole(option.value)}
                className={`rounded-full border px-3 py-2 text-xs font-black transition ${
                  draft.targetRoles.includes(option.value)
                    ? 'hhr-selected border-teal-500'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>

        <section className="space-y-3 rounded-xl border border-slate-100 bg-slate-50/80 p-4">
          <p className="text-xs font-semibold text-slate-600">Turnos</p>
          <div className="flex flex-wrap gap-2">
            {REMINDER_SHIFT_OPTIONS.map(option => (
              <button
                key={option.value}
                type="button"
                onClick={() => toggleShift(option.value)}
                className={`rounded-full border px-3 py-2 text-xs font-black transition ${
                  draft.targetShifts.includes(option.value)
                    ? 'hhr-selected border-teal-500'
                    : 'border-slate-200 bg-white text-slate-600'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </section>

        <section className="space-y-3 rounded-xl border border-slate-100 bg-slate-50/80 p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-semibold text-slate-600">Imagen opcional</p>
            {draft.imageUrl && (
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
                <input
                  type="checkbox"
                  checked={removeImage}
                  onChange={event => setRemoveImage(event.target.checked)}
                />
                Quitar imagen actual
              </label>
            )}
          </div>
          <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-white px-4 py-4 text-sm font-semibold text-slate-600">
            <ImagePlus size={18} />
            <span>{imageFile ? imageFile.name : 'Seleccionar imagen JPG, PNG o WEBP'}</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={event => setImageFile(event.target.files?.[0] ?? null)}
            />
          </label>
          {preview.failed && (
            <button type="button" onClick={preview.retry}>
              Reintentar vista previa
            </button>
          )}
          {preview.url && (
            <img
              src={preview.url}
              alt="Vista previa del aviso"
              className="max-h-44 w-full rounded-lg border border-slate-100 bg-white object-contain"
            />
          )}
        </section>

        <ReminderTabsEditor
          tabs={draft.tabs ?? []}
          mainTabLabel={draft.mainTabLabel ?? ''}
          tabImages={tabImages}
          onTabsChange={tabs => setDraft(previous => ({ ...previous, tabs }))}
          onMainTabLabelChange={mainTabLabel =>
            setDraft(previous => ({ ...previous, mainTabLabel }))
          }
          onTabImageChange={(tabId, change) =>
            setTabImages(previous => ({ ...previous, [tabId]: change }))
          }
        />

        <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
          <input
            type="checkbox"
            checked={draft.isActive}
            onChange={event =>
              setDraft(previous => ({ ...previous, isActive: event.target.checked }))
            }
          />
          Aviso activo
        </label>

        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={processing}
            className={buttonClassName('secondary')}
          >
            Cancelar
          </button>
          <button type="submit" disabled={processing} className={buttonClassName('primary')}>
            {processing ? 'Guardando...' : reminder ? 'Guardar cambios' : 'Crear aviso'}
          </button>
        </div>
      </form>
    </BaseModal>
  );
};
