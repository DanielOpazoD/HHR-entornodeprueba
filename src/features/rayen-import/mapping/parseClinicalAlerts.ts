import type { PatientClinicalAlert } from '@/types/domain/clinicalAlerts';
import { parseStrictIsoInstant } from '@/utils/strictIsoInstant';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

/** Eloísa caps a note at 255 characters; the census keeps a bounded copy of each. */
const MAX_ALERT_TEXT = 500;
const MAX_ALERTS = 30;

const text = (value: unknown, max = 120): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** Rapa Nui wall clock of an Eloísa instant; a stamp without its offset is not guessed. */
const rapaNuiStamp = (value: unknown): string => {
  const raw = text(value, 40);
  const instant = parseStrictIsoInstant(raw.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  if (!instant) return '';
  const { iso, hhmm } = calendarStampInClinicalTimeZone(instant);
  return `${iso}T${hhmm}`;
};

/**
 * Active notes of Eloísa's «Alertas» panel (`entrySummary/alertEntry`). Measured 2026-11-03 in
 * Ficha Médico's own code: a note stops being active once archived, deleted or ended. Unsigned
 * drafts are not published yet and stay out. Newest first, in a stable order.
 * null means the list cannot replace the last verified set. [] confirms no active notes.
 */
export const parseClinicalAlerts = (entries: readonly unknown[]): PatientClinicalAlert[] | null => {
  const active = new Map<string, PatientClinicalAlert>();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const item = entry as Record<string, unknown>;
    if (item.archived === true || item.deleted === true || item.isSigned === false) continue;
    if (item.deletedDateTime != null || item.endDateTime != null) {
      if (!rapaNuiStamp(item.deletedDateTime) && !rapaNuiStamp(item.endDateTime)) return null;
      continue;
    }
    if (
      item.isSigned !== true ||
      (item.archived != null && item.archived !== false) ||
      (item.deleted != null && item.deleted !== false)
    )
      return null;
    const id =
      text(item.guid) ||
      (typeof item.id === 'number' && Number.isSafeInteger(item.id)
        ? String(item.id)
        : text(item.id));
    const body = text(item.observation, MAX_ALERT_TEXT);
    const recordedAt = rapaNuiStamp(item.startDateTime);
    if (!id || !body || !recordedAt) return null;
    const author = text(item.authorHealthCarePractitionerName);
    const role = text(item.authorHealthCarePractitionerRoleName);
    active.set(id, {
      id,
      text: body,
      recordedAt,
      ...(author ? { author } : {}),
      ...(role ? { role } : {}),
      ...(item.visitor === true ? { visitor: true } : {}),
    });
  }
  return [...active.values()]
    .sort(
      (left, right) =>
        right.recordedAt.localeCompare(left.recordedAt) || left.id.localeCompare(right.id)
    )
    .slice(0, MAX_ALERTS);
};
