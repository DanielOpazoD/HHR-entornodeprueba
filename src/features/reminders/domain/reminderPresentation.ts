import type { ReminderReadReceipt } from '@/types/reminders';
import { REMINDER_PRIORITY_LABELS } from '@/features/reminders/domain/reminderUiOptions';
import { isIndefiniteReminder } from '@/features/reminders/domain/reminderValidity';
import { formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';
import { readClinicalTimestamp } from '@/utils/clinicalTimeZone';

export const formatReminderShiftLabel = (
  shift: Pick<ReminderReadReceipt, 'shift'>['shift']
): string => (shift === 'day' ? 'Dia' : 'Noche');

export const formatReminderDateRange = (startDate: string, endDate: string): string =>
  isIndefiniteReminder(endDate)
    ? `desde ${formatClinicalDayMonthYear(startDate)} · indefinida`
    : `${formatClinicalDayMonthYear(startDate)} a ${formatClinicalDayMonthYear(endDate)}`;

export const formatReminderPriorityLabel = (priority: number): string =>
  `Prioridad ${REMINDER_PRIORITY_LABELS[priority] ?? priority}`;

export const formatReminderReceiptDate = (receipt: Pick<ReminderReadReceipt, 'dateKey'>): string =>
  receipt.dateKey ? formatClinicalDayMonthYear(receipt.dateKey) : 'Legacy';

/** Formats an ISO read instant as clear hospital-clock `DD-MM-YYYY · HH:mm` (Rapa Nui). */
export const formatReminderReadAt = (readAt: string): string => {
  const trimmed = readAt.trim();
  if (!trimmed) return '—';
  const stamp = readClinicalTimestamp(trimmed);
  if (!stamp) return trimmed;
  return `${formatClinicalDayMonthYear(stamp.iso)} · ${stamp.hhmm}`;
};
