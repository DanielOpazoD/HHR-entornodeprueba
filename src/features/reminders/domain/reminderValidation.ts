import type { Reminder, ReminderShift, ReminderTab, ReminderType } from '@/types/reminders';
import type { UserRole } from '@/types/authRoleTypes';
import {
  REMINDER_TAB_TITLE_MAX_LENGTH,
  REMINDER_TABS_MAX,
} from '@/features/reminders/domain/reminderTabs';
import { isIndefiniteReminder } from '@/features/reminders/domain/reminderValidity';

export interface ReminderTabDraftInput {
  id: string;
  title: string;
  message: string;
  /** Imagen ya guardada de la pestaña; la ruta en Storage se conserva desde el aviso previo. */
  imageUrl?: string;
}

export interface ReminderDraftInput {
  title: string;
  message: string;
  imageUrl?: string;
  /** Etiqueta de la primera pestaña; sólo se guarda cuando hay pestañas adicionales. */
  mainTabLabel?: string;
  /** Pestañas adicionales del aviso avanzado, en orden. */
  tabs?: ReminderTabDraftInput[];
  type: ReminderType;
  targetRoles: UserRole[];
  targetShifts: ReminderShift[];
  startDate: string;
  endDate: string;
  priority: number;
  isActive: boolean;
}

export interface ReminderValidationIssue {
  field: string;
  message: string;
}

export interface ReminderDraftValidationOptions {
  /** Pestañas que recibirán una imagen nueva al guardar y por eso pueden ir sin mensaje. */
  tabIdsWithPendingImage?: readonly string[];
}

export const REMINDER_TITLE_MAX_LENGTH = 100;
export const REMINDER_MESSAGE_MAX_LENGTH = 2000;

const validateReminderTabs = (
  draft: ReminderDraftInput,
  options: ReminderDraftValidationOptions
): ReminderValidationIssue[] => {
  const issues: ReminderValidationIssue[] = [];
  const tabs = draft.tabs ?? [];
  if (tabs.length === 0) return issues;

  if (tabs.length > REMINDER_TABS_MAX) {
    issues.push({
      field: 'tabs',
      message: `Un aviso admite como máximo ${REMINDER_TABS_MAX} pestañas adicionales.`,
    });
  }
  if ((draft.mainTabLabel?.trim().length ?? 0) > REMINDER_TAB_TITLE_MAX_LENGTH) {
    issues.push({
      field: 'mainTabLabel',
      message: `El nombre de la primera pestaña no puede superar los ${REMINDER_TAB_TITLE_MAX_LENGTH} caracteres.`,
    });
  }

  const pendingImages = new Set(options.tabIdsWithPendingImage ?? []);
  const seenIds = new Set<string>();
  tabs.forEach((tab, index) => {
    const position = index + 2;
    const field = `tabs.${index}`;
    const trimmedTitle = tab.title.trim();
    const trimmedMessage = tab.message.trim();

    if (!tab.id || seenIds.has(tab.id)) {
      issues.push({
        field,
        message: `La pestaña ${position} no tiene un identificador válido. Elimínala y agrégala de nuevo.`,
      });
    }
    seenIds.add(tab.id);

    if (!trimmedTitle) {
      issues.push({ field, message: `La pestaña ${position} necesita un título.` });
    } else if (trimmedTitle.length > REMINDER_TAB_TITLE_MAX_LENGTH) {
      issues.push({
        field,
        message: `El título de la pestaña ${position} no puede superar los ${REMINDER_TAB_TITLE_MAX_LENGTH} caracteres.`,
      });
    }
    if (trimmedMessage.length > REMINDER_MESSAGE_MAX_LENGTH) {
      issues.push({
        field,
        message: `El mensaje de la pestaña ${position} no puede superar los ${REMINDER_MESSAGE_MAX_LENGTH} caracteres.`,
      });
    }
    if (!trimmedMessage && !tab.imageUrl?.trim() && !pendingImages.has(tab.id)) {
      issues.push({
        field,
        message: `La pestaña ${position} necesita un mensaje o una imagen.`,
      });
    }
  });

  return issues;
};

export const validateReminderDraft = (
  draft: ReminderDraftInput,
  options: ReminderDraftValidationOptions = {}
): ReminderValidationIssue[] => {
  const issues: ReminderValidationIssue[] = [];
  const trimmedTitle = draft.title.trim();
  const trimmedMessage = draft.message.trim();

  if (!trimmedTitle) {
    issues.push({ field: 'title', message: 'El título es obligatorio.' });
  } else if (trimmedTitle.length > REMINDER_TITLE_MAX_LENGTH) {
    issues.push({
      field: 'title',
      message: `El título no puede superar los ${REMINDER_TITLE_MAX_LENGTH} caracteres.`,
    });
  }
  if (!trimmedMessage) {
    issues.push({ field: 'message', message: 'El mensaje es obligatorio.' });
  } else if (trimmedMessage.length > REMINDER_MESSAGE_MAX_LENGTH) {
    issues.push({
      field: 'message',
      message: `El mensaje no puede superar los ${REMINDER_MESSAGE_MAX_LENGTH} caracteres.`,
    });
  }
  issues.push(...validateReminderTabs(draft, options));
  if (draft.targetRoles.length === 0) {
    issues.push({ field: 'targetRoles', message: 'Selecciona al menos un rol destinatario.' });
  }
  if (draft.targetShifts.length === 0) {
    issues.push({ field: 'targetShifts', message: 'Selecciona al menos un turno.' });
  }
  if (!draft.startDate) {
    issues.push({
      field: 'dateRange',
      message: isIndefiniteReminder(draft.endDate)
        ? 'Debes indicar el inicio de la vigencia.'
        : 'Debes indicar inicio y fin de vigencia.',
    });
  } else if (!isIndefiniteReminder(draft.endDate)) {
    if (!draft.endDate) {
      issues.push({ field: 'dateRange', message: 'Debes indicar inicio y fin de vigencia.' });
    } else if (draft.startDate > draft.endDate) {
      issues.push({
        field: 'dateRange',
        message: 'La fecha de inicio no puede ser posterior a la fecha de término.',
      });
    }
  }
  if (draft.priority < 1 || draft.priority > 3) {
    issues.push({ field: 'priority', message: 'La prioridad debe estar entre 1 y 3.' });
  }

  return issues;
};

/**
 * Pestañas listas para guardar. La imagen de cada una viene del aviso previo (misma pestaña por id),
 * nunca del borrador: así la URL y su ruta en Storage se conservan siempre juntas.
 */
const buildReminderTabsFromDraft = (
  draft: ReminderDraftInput,
  previous?: Reminder | null
): ReminderTab[] =>
  (draft.tabs ?? []).map(tab => {
    const previousTab = previous?.tabs?.find(item => item.id === tab.id);
    return {
      id: tab.id,
      title: tab.title.trim(),
      message: tab.message.trim(),
      ...(previousTab?.imageUrl ? { imageUrl: previousTab.imageUrl } : {}),
      ...(previousTab?.imagePath ? { imagePath: previousTab.imagePath } : {}),
    };
  });

export const buildReminderFromDraft = (
  id: string,
  draft: ReminderDraftInput,
  metadata: Pick<Reminder, 'createdBy' | 'createdByName' | 'createdAt' | 'updatedAt'>,
  previous?: Reminder | null
): Reminder => {
  const tabs = buildReminderTabsFromDraft(draft, previous);
  const mainTabLabel = draft.mainTabLabel?.trim();

  return {
    id,
    title: draft.title.trim(),
    message: draft.message.trim(),
    imageUrl: draft.imageUrl?.trim() || previous?.imageUrl,
    imagePath: previous?.imagePath,
    // Un aviso simple no lleva `tabs` ni `mainTabLabel`: el documento queda igual que antes.
    ...(tabs.length > 0 ? { tabs, ...(mainTabLabel ? { mainTabLabel } : {}) } : {}),
    type: draft.type,
    targetRoles: draft.targetRoles,
    targetShifts: draft.targetShifts,
    startDate: draft.startDate,
    endDate: draft.endDate,
    priority: draft.priority,
    isActive: draft.isActive,
    createdBy: previous?.createdBy || metadata.createdBy,
    createdByName: previous?.createdByName || metadata.createdByName,
    createdAt: previous?.createdAt || metadata.createdAt,
    updatedAt: metadata.updatedAt,
  };
};
