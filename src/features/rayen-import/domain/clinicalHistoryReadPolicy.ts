import { isCalendarDate } from '@/utils/clinicalDateUtils';
import type { ClinicalSyncCheckpoint } from '@/types/domain/clinicalSync';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

export const CLINICAL_FULL_REVALIDATION_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const CLINICAL_FULL_REVALIDATION_RETRY_INTERVAL_MS = 15 * 60 * 1000;
export const CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS = 14;

export interface ClinicalHistoryReadPolicy {
  lookbackDays?: number;
  fullValidationAt?: string;
  fullValidationAttemptAt?: string;
}

export const confirmFullWindow = (
  policy: ClinicalHistoryReadPolicy,
  effectiveLookbackDays: unknown
): string | undefined =>
  policy.fullValidationAt &&
  policy.lookbackDays !== undefined &&
  typeof effectiveLookbackDays === 'number' &&
  Number.isSafeInteger(effectiveLookbackDays) &&
  effectiveLookbackDays > 0 &&
  effectiveLookbackDays >= policy.lookbackDays
    ? policy.fullValidationAt
    : undefined;

/** Explicit conservative bounds certified by the extension after the history request completes. */
export interface AuthoritativeHistoryWindow {
  startIsoDay: string;
  endIsoDay: string;
}

const isCanonicalIsoDay = (value: unknown): value is string =>
  typeof value === 'string' && isCalendarDate(value);

/** Absence is actionable only when the extension explicitly certifies both coverage boundaries. */
export const confirmAuthoritativeHistoryWindow = (
  policy: ClinicalHistoryReadPolicy,
  effectiveLookbackDays: unknown,
  startIsoDay: unknown,
  endIsoDay: unknown
): AuthoritativeHistoryWindow | undefined => {
  if (
    !confirmFullWindow(policy, effectiveLookbackDays) ||
    !isCanonicalIsoDay(startIsoDay) ||
    !isCanonicalIsoDay(endIsoDay) ||
    startIsoDay > endIsoDay
  ) {
    return undefined;
  }
  const coveredDays =
    Math.floor(
      (Date.parse(`${endIsoDay}T00:00:00Z`) - Date.parse(`${startIsoDay}T00:00:00Z`)) / 86_400_000
    ) + 1;
  return coveredDays > 0 && coveredDays <= Number(effectiveLookbackDays)
    ? { startIsoDay, endIsoDay }
    : undefined;
};

export const confirmAuthoritativeHistoryResponse = (
  policy: ClinicalHistoryReadPolicy,
  response: {
    effectiveLookbackDays?: unknown;
    coverageWindowStartIsoDay?: unknown;
    coverageWindowEndIsoDay?: unknown;
  }
): AuthoritativeHistoryWindow | undefined =>
  confirmAuthoritativeHistoryWindow(
    policy,
    response.effectiveLookbackDays,
    response.coverageWindowStartIsoDay,
    response.coverageWindowEndIsoDay
  );

/**
 * Rayen's history route only accepts a day-window, not an event watermark. Keep the short adaptive
 * window for normal runs and perform one full validation per day to catch late corrections.
 * Historical requests must still reach their selected day after a checkpoint becomes fresh.
 */
export const createClinicalHistoryReadPolicy = (censusDate: string, now: Date) => {
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return (): ClinicalHistoryReadPolicy => ({});

  const censusStart = Date.parse(`${censusDate}T00:00:00Z`);
  const nowStart = Date.parse(`${calendarStampInClinicalTimeZone(now).iso}T00:00:00Z`);
  const ageDays = Number.isFinite(censusStart)
    ? Math.floor((nowStart - censusStart) / 86_400_000)
    : 0;
  const lookbackDays = Math.max(CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS, ageDays + 2);
  const stamp = now.toISOString();
  const covers = (at: string | undefined, days: number | undefined, interval: number) => {
    if (!at || !Number.isSafeInteger(days) || Number(days) < lookbackDays) return false;
    const elapsed = nowMs - Date.parse(at);
    return elapsed >= 0 && elapsed < interval;
  };

  return (checkpoint?: ClinicalSyncCheckpoint): ClinicalHistoryReadPolicy => {
    const fresh = [checkpoint?.sources.scales, checkpoint?.sources.staffing].some(
      source =>
        covers(
          source?.lastFullValidationAt,
          source?.lastFullValidationLookbackDays,
          CLINICAL_FULL_REVALIDATION_INTERVAL_MS
        ) ||
        covers(
          source?.lastFullValidationAttemptAt,
          source?.lastFullValidationAttemptLookbackDays,
          CLINICAL_FULL_REVALIDATION_RETRY_INTERVAL_MS
        )
    );
    // An adaptive read must still reach the selected historical day.
    if (fresh)
      return lookbackDays > CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS ? { lookbackDays } : {};
    return { lookbackDays, fullValidationAttemptAt: stamp, fullValidationAt: stamp };
  };
};
