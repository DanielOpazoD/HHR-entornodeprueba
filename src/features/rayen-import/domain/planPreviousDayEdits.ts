/**
 * Plans which PREVIOUS days a sync would modify (Capability A of "conciliar contra el egreso
 * oficial"): every discharge / report egreso whose clinical census day (`correctedDay`) is
 * earlier than the census day being synced. Grouped by day, with per-day flags (does a record exist,
 * is the nurse editing window still open, is the day already signed) resolved via injected probes so
 * the function stays pure and testable.
 */

import { diffCalendarDays } from '@/utils/clinicalDateUtils';
import type { CensusImportDiff, PreviousDayEdit } from '../contracts/censusImportDiff';

export const MAX_CROSS_DAY_CORRECTION_LOOKBACK_DAYS = 30;

export const isWithinCrossDayLookback = (
  day: string | undefined,
  censusDay: string
): day is string => {
  if (!day) return false;
  const delta = diffCalendarDays(day, censusDay);
  return delta !== null && delta >= 1 && delta <= MAX_CROSS_DAY_CORRECTION_LOOKBACK_DAYS;
};

export interface PreviousDayProbes {
  /** Whether a daily record already exists for `day`. */
  recordExists: (day: string) => boolean;
  /** Whether a nurse may still write `day` (Firestore ~48h window); false → needs admin. */
  withinEditingWindow: (day: string) => boolean;
  /** Whether `day`'s record carries a medical signature (already "closed"). */
  isSigned: (day: string) => boolean;
  /** Whether `day` already holds this exact episode (or the RUT for legacy evidence). */
  alreadyDischarged: (day: string, rut: string, encounterId?: string) => boolean;
}

export const planPreviousDayEdits = (
  diff: CensusImportDiff,
  censusDay: string,
  probes: PreviousDayProbes
): PreviousDayEdit[] => {
  // Every egreso the report attributes to an EARLIER island day than the census day — both bed-
  // occupying discharges (reconcile/known) and report egresos (unknown RUN, e.g. a late sync where
  // the source filed the alta a day ahead) — is filed on that real day.
  const candidates: Array<{
    correctedDay?: string;
    patientName: string;
    rut: string;
    bedId?: string;
    encounterId?: string;
    maternalReviewId?: string;
  }> = [
    ...diff.discharges.map(entry => ({ ...entry, rut: entry.rut })),
    ...(diff.reportEgresos ?? []).map(entry => ({ ...entry, rut: entry.run })),
    ...(diff.maternalDischargeReviews ?? []).map(review => ({
      ...review.maternalDischarge,
      rut: review.maternalDischarge.rut,
      maternalReviewId: review.reviewId,
    })),
  ];

  const heldReviewDays = new Set(
    (diff.maternalDischargeReviews ?? [])
      .map(review => review.maternalDischarge.correctedDay)
      .filter((day): day is string => isWithinCrossDayLookback(day, censusDay))
  );

  const subjectsByDay = new Map<string, NonNullable<PreviousDayEdit['dischargeSubjects']>>();
  for (const candidate of candidates) {
    const day = candidate.correctedDay;
    // Only island days strictly earlier than the day being synced and within the 30-day lookback window.
    if (!isWithinCrossDayLookback(day, censusDay)) continue;
    // Skip a patient whose egreso is ALREADY consigned in that day's HHR record (verified by RUT):
    // re-adding it would be a no-op, so the "falta el egreso de X" message makes no sense.
    if (probes.alreadyDischarged(day, candidate.rut, candidate.encounterId)) continue;
    const subjects = subjectsByDay.get(day) ?? [];
    subjects.push({
      patientName: candidate.patientName,
      ...(candidate.encounterId ? { clinicalEpisodeId: candidate.encounterId } : {}),
      ...(candidate.bedId ? { bedId: candidate.bedId } : {}),
      ...(candidate.rut ? { rut: candidate.rut } : {}),
      ...(candidate.maternalReviewId ? { maternalReviewId: candidate.maternalReviewId } : {}),
    });
    subjectsByDay.set(day, subjects);
  }

  return [...subjectsByDay.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([day, subjects]) => ({
      day,
      reason: 'discharge-day-correction' as const,
      patientNames: subjects.map(subject => subject.patientName),
      ...(heldReviewDays.has(day) ? { dischargeSubjects: subjects } : {}),
      recordExists: probes.recordExists(day),
      withinEditingWindow: probes.withinEditingWindow(day),
      isSigned: probes.isSigned(day),
    }));
};
