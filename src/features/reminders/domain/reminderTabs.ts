import type { Reminder, ReminderTab } from '@/types/reminders';

export const REMINDER_TABS_MAX = 6;
export const REMINDER_TAB_TITLE_MAX_LENGTH = 40;
export const REMINDER_DEFAULT_MAIN_TAB_LABEL = 'General';

/** Identificador de la pestaña del contenido principal; nunca se guarda en `tabs`. */
export const REMINDER_MAIN_PANEL_ID = '__main__';

export interface ReminderPanel {
  id: string;
  label: string;
  message: string;
  imageUrl?: string;
  imageAlt: string;
}

export const buildReminderTabId = (): string => {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `t${random}`;
};

/** Nombre de archivo propio de la pestaña: no choca con otra pestaña ni con la imagen principal. */
export const buildReminderTabImageFileName = (tabId: string, fileName: string): string =>
  `tab-${tabId}-${fileName}`;

export const hasReminderTabs = (reminder: Pick<Reminder, 'tabs'>): boolean =>
  (reminder.tabs?.length ?? 0) > 0;

export const listReminderTabImagePaths = (tabs: readonly ReminderTab[] | undefined): string[] =>
  (tabs ?? []).flatMap(tab => (tab.imagePath ? [tab.imagePath] : []));

/** El contenido principal seguido de las pestañas adicionales, en el orden en que se leen. */
export const buildReminderPanels = (
  reminder: Pick<Reminder, 'title' | 'message' | 'imageUrl' | 'mainTabLabel' | 'tabs'>
): [ReminderPanel, ...ReminderPanel[]] => [
  {
    id: REMINDER_MAIN_PANEL_ID,
    label: reminder.mainTabLabel?.trim() || REMINDER_DEFAULT_MAIN_TAB_LABEL,
    message: reminder.message,
    imageUrl: reminder.imageUrl,
    imageAlt: reminder.title,
  },
  ...(reminder.tabs ?? []).map(tab => ({
    id: tab.id,
    label: tab.title,
    message: tab.message,
    imageUrl: tab.imageUrl,
    imageAlt: `${reminder.title} — ${tab.title}`,
  })),
];
