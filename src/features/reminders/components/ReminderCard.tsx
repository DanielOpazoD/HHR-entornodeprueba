import React from 'react';
import { useStorageImage } from '@/hooks/useStorageImage';
import { CalendarRange, CheckCircle2, Maximize2, Users } from 'lucide-react';
import clsx from 'clsx';
import type { Reminder } from '@/types/reminders';
import { ReminderImageViewer } from '@/features/reminders/components/ReminderImageViewer';
import { formatReminderDateRange } from '@/features/reminders/domain/reminderPresentation';
import { parseReminderMessageSegments } from '@/features/reminders/domain/reminderLinks';
import {
  buildReminderPanels,
  hasReminderTabs,
  type ReminderPanel,
} from '@/features/reminders/domain/reminderTabs';
import { getReminderRoleLabel } from '@/features/reminders/domain/reminderUiOptions';

/** Imagen de un aviso: completa y sin recorte en la tarjeta, ampliable a ventana completa. */
const ReminderImage: React.FC<{ src: string; alt: string }> = ({ src: source, alt }) => {
  const [isViewerOpen, setIsViewerOpen] = React.useState(false);
  const { url: src, failed, retry } = useStorageImage(source, 'reminders');
  if (!src)
    return failed ? (
      <button type="button" onClick={retry} className="text-sm font-medium text-teal-700 underline">
        No se pudo cargar la imagen. Reintentar
      </button>
    ) : (
      <p role="status" className="text-sm text-slate-500">
        Cargando imagen…
      </p>
    );

  return (
    <>
      <button
        type="button"
        onClick={() => setIsViewerOpen(true)}
        aria-label={`Ampliar imagen: ${alt}`}
        title="Ampliar imagen"
        className="relative block w-full cursor-zoom-in overflow-hidden rounded-[1.25rem] border border-slate-100 bg-slate-50 transition hover:border-slate-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
      >
        <img
          src={src}
          alt={alt}
          className="mx-auto block max-h-[60vh] max-w-full object-contain"
          loading="lazy"
        />
        <span
          aria-hidden="true"
          className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white/90 px-1.5 py-1 text-[10px] font-semibold text-slate-600"
        >
          <Maximize2 size={11} />
          Ampliar
        </span>
      </button>
      {isViewerOpen && (
        <ReminderImageViewer src={src} alt={alt} onClose={() => setIsViewerOpen(false)} />
      )}
    </>
  );
};

interface ReminderCardProps {
  reminder: Reminder;
  unread?: boolean;
  onMarkAsRead?: (reminderId: string) => void | Promise<void>;
}

const MESSAGE_CLASS = 'whitespace-pre-wrap text-[15px] font-medium leading-relaxed text-slate-600';
const LINK_CLASS =
  'font-semibold text-teal-700 underline decoration-teal-700/40 underline-offset-2 transition-colors hover:text-teal-800 hover:decoration-teal-800 break-words';

const ReminderMessageText: React.FC<{ message: string; className?: string }> = ({
  message,
  className,
}) => {
  const segments = React.useMemo(() => parseReminderMessageSegments(message), [message]);
  return (
    <p className={clsx(MESSAGE_CLASS, className)}>
      {segments.map((segment, index) =>
        segment.type === 'link' ? (
          <a
            key={`${segment.href}-${index}`}
            href={segment.href}
            target="_blank"
            rel="noopener noreferrer"
            className={LINK_CLASS}
          >
            {segment.label}
          </a>
        ) : (
          <React.Fragment key={index}>{segment.text}</React.Fragment>
        )
      )}
    </p>
  );
};

interface ReminderTabListProps {
  panels: ReminderPanel[];
  activePanelId: string;
  baseId: string;
  onSelect: (panelId: string) => void;
}

const ReminderTabList: React.FC<ReminderTabListProps> = ({
  panels,
  activePanelId,
  baseId,
  onSelect,
}) => {
  const tabRefs = React.useRef(new Map<string, HTMLButtonElement>());

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const lastIndex = panels.length - 1;
    const nextIndex =
      event.key === 'ArrowRight'
        ? index === lastIndex
          ? 0
          : index + 1
        : event.key === 'ArrowLeft'
          ? index === 0
            ? lastIndex
            : index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? lastIndex
              : -1;
    const nextPanel = panels[nextIndex];
    if (!nextPanel) return;
    event.preventDefault();
    onSelect(nextPanel.id);
    tabRefs.current.get(nextPanel.id)?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label="Secciones del aviso"
      className="flex flex-wrap gap-x-1 border-b border-slate-200"
    >
      {panels.map((panel, index) => {
        const selected = panel.id === activePanelId;
        return (
          <button
            key={panel.id}
            ref={element => {
              if (element) tabRefs.current.set(panel.id, element);
              else tabRefs.current.delete(panel.id);
            }}
            type="button"
            role="tab"
            id={`${baseId}-tab-${index}`}
            aria-selected={selected}
            aria-controls={`${baseId}-panel`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(panel.id)}
            onKeyDown={event => handleKeyDown(event, index)}
            className={clsx(
              '-mb-px max-w-[16rem] truncate border-b-2 px-2.5 py-1.5 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-600',
              selected
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700'
            )}
          >
            {panel.label}
          </button>
        );
      })}
    </div>
  );
};

export const ReminderCard: React.FC<ReminderCardProps> = ({
  reminder,
  unread = false,
  onMarkAsRead,
}) => {
  const baseId = React.useId();
  const [selectedPanelId, setSelectedPanelId] = React.useState<string | null>(null);
  const rolesSummary = reminder.targetRoles.map(getReminderRoleLabel).join(', ');
  const showTabs = hasReminderTabs(reminder);
  const panels = buildReminderPanels(reminder);
  const mainPanel = panels[0];
  // Si la pestaña elegida desaparece al actualizarse el aviso, se vuelve al contenido principal.
  const activePanel = panels.find(panel => panel.id === selectedPanelId) ?? mainPanel;
  const activePanelIndex = panels.indexOf(activePanel);

  const markAsReadButton = onMarkAsRead && unread && (
    <button
      type="button"
      onClick={() => onMarkAsRead(reminder.id)}
      className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-black uppercase tracking-[0.18em] text-slate-500 transition hover:border-slate-300 hover:text-slate-700"
    >
      <CheckCircle2 size={12} />
      Visto
    </button>
  );

  return (
    <article
      className={clsx(
        'rounded-[1.5rem] border bg-white p-4 shadow-sm transition-all',
        unread ? 'border-sky-300 shadow-sky-100/70' : 'border-slate-100'
      )}
    >
      {showTabs ? (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h3 className="min-w-0 text-lg font-black tracking-tight text-slate-900">
              {reminder.title}
            </h3>
            {markAsReadButton}
          </div>
          <div className="mt-2">
            <ReminderTabList
              panels={panels}
              activePanelId={activePanel.id}
              baseId={baseId}
              onSelect={setSelectedPanelId}
            />
          </div>
          <div
            role="tabpanel"
            id={`${baseId}-panel`}
            aria-labelledby={`${baseId}-tab-${activePanelIndex}`}
            tabIndex={0}
            className="mt-3 space-y-3 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
          >
            {activePanel.message && <ReminderMessageText message={activePanel.message} />}
            {activePanel.imageUrl && (
              <ReminderImage src={activePanel.imageUrl} alt={activePanel.imageAlt} />
            )}
            {!activePanel.message && !activePanel.imageUrl && (
              <p className="text-xs font-medium text-slate-400">Esta pestaña no tiene contenido.</p>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-2">
              <div>
                <h3 className="text-lg font-black tracking-tight text-slate-900">
                  {reminder.title}
                </h3>
                <ReminderMessageText message={reminder.message} className="mt-2" />
              </div>
            </div>
            {markAsReadButton}
          </div>

          {reminder.imageUrl && (
            <div className="mt-4">
              <ReminderImage src={reminder.imageUrl} alt={reminder.title} />
            </div>
          )}
        </>
      )}

      <div className="mt-4 grid gap-3 text-xs font-semibold text-slate-500 md:grid-cols-2">
        <div className="flex items-center gap-2">
          <CalendarRange size={14} />
          Vigencia {formatReminderDateRange(reminder.startDate, reminder.endDate)}
        </div>
        <div className="flex items-center gap-2">
          <Users size={14} />
          {rolesSummary}
        </div>
      </div>
    </article>
  );
};
