import { resolveCurrentClinicalDay } from '@/utils/clinicalDayAdmissionUtils';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

const MILLISECONDS_PER_DAY = 86_400_000;

const isoDayInRapaNui = (date: Date): string => calendarStampInClinicalTimeZone(date).iso;

/** Census day currently under the responsibility of the active nursing shift in Rapa Nui. */
export const clinicalCensusDayInRapaNui = (now: Date = new Date()): string =>
  resolveCurrentClinicalDay(now);

export type CensusSyncTargetKind = 'current' | 'historical' | 'unsupported';

export interface CensusSyncTarget {
  kind: CensusSyncTargetKind;
  /** Rapa Nui calendar day at request time; may lead clinicalDay before handoff. */
  calendarDay: string;
  /** Clinical day that was active when the synchronization started. */
  clinicalDay: string;
  /** 0 for an accepted current target, positive for a past day, null when invalid. */
  lookbackDays: number | null;
}

const isoDayNumber = (iso: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [yearStr, monthStr, dayStr] = iso.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  const timestamp = Date.UTC(year, month - 1, day);
  if (new Date(timestamp).toISOString().slice(0, 10) !== iso) return null;
  return timestamp / MILLISECONDS_PER_DAY;
};

export const resolveCensusSyncTarget = (
  censusIsoDay: string,
  now: Date = new Date()
): CensusSyncTarget => {
  const calendarDay = isoDayInRapaNui(now);
  const clinicalDay = clinicalCensusDayInRapaNui(now);
  const targetDayNumber = isoDayNumber(censusIsoDay);
  const clinicalDayNumber = isoDayNumber(clinicalDay);
  const clinicalLookbackDays =
    targetDayNumber === null || clinicalDayNumber === null
      ? null
      : clinicalDayNumber - targetDayNumber;
  // Before the morning handoff, a manually copied record for the new calendar date coexists with
  // the still-active previous clinical day. Both are explicit current targets; a run crossing the
  // handoff remains protected by validatePreparedRayenSyncContextAtCompletion.
  const isPreHandoffCalendarTarget =
    censusIsoDay === calendarDay && calendarDay !== clinicalDay && targetDayNumber !== null;
  const lookbackDays = isPreHandoffCalendarTarget ? 0 : clinicalLookbackDays;
  const kind: CensusSyncTargetKind =
    lookbackDays === 0
      ? 'current'
      : lookbackDays !== null && lookbackDays >= 1
        ? 'historical'
        : 'unsupported';
  return { kind, calendarDay, clinicalDay, lookbackDays };
};
