import {
  ensureDbReady,
  hospitalDB,
  isDatabaseInFallbackMode,
} from '@/services/storage/indexeddb/indexedDbCore';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  previousCensusIsoDay,
  resolveCudyrOwningCensusDay,
} from '@/domain/evaluationScales/importedCudyr';
import { cudyrSourceInstant } from '@/domain/cudyr/cudyrPlacementTimeline';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import type { CudyrArchiveOutboxPayload } from '@/types/domain/cudyrHistory';
import type { CudyrSourcePlacement } from '@/types/domain/cudyrPlacement';

const MAX_PLACEMENT_SPAN_DAYS = 366;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface PendingCudyrEpisode {
  clinicalEpisodeId: string;
  dates: string[];
  /** R13-02: Set when the queued capture lacks local movement context; conservatively blocks dates <= authorityDate for this episode. */
  contextUnknownBefore?: string;
}

const expandIsoRange = (from: string, to: string): string[] => {
  if (!ISO_DAY_RE.test(from) || !ISO_DAY_RE.test(to) || from > to) return [];
  const floor = addCalendarDays(to, -MAX_PLACEMENT_SPAN_DAYS);
  const start = from < floor ? floor : from;
  const dates: string[] = [];
  let cursor = start;
  let guard = 0;
  while (cursor <= to && guard <= MAX_PLACEMENT_SPAN_DAYS + 2) {
    dates.push(cursor);
    cursor = addCalendarDays(cursor, 1);
    guard += 1;
  }
  return dates;
};

/**
 * R4-05: Collects every clinical night covered by `sourcePlacements` (including D-1 for
 * post-midnight 00:00–01:00 interval starts) up to `authorityDate` (aligned with server 366-day window).
 */
const collectPlacementAffectedDates = (
  placements: readonly CudyrSourcePlacement[] | undefined,
  authorityDate: string
): string[] => {
  if (!placements?.length || !authorityDate) return [];
  const dates = new Set<string>();
  for (const placement of placements) {
    const startMs = cudyrSourceInstant(placement.sourceStartAt);
    if (startMs === null) continue;
    const startDay = getClinicalCalendarDateISO(new Date(startMs));
    const endMs = cudyrSourceInstant(placement.sourceEndAt);
    const rawEndDay = endMs !== null ? getClinicalCalendarDateISO(new Date(endMs)) : authorityDate;
    const clampedEnd = rawEndDay < authorityDate ? rawEndDay : authorityDate;
    const earliest = addCalendarDays(clampedEnd, -MAX_PLACEMENT_SPAN_DAYS);
    const startInclusive = previousCensusIsoDay(startDay);
    if (startInclusive < earliest) dates.add(startInclusive);
    const begin = startInclusive > earliest ? startInclusive : earliest;
    let cursor = begin;
    let guard = 0;
    while (cursor <= clampedEnd && guard <= MAX_PLACEMENT_SPAN_DAYS + 2) {
      dates.add(cursor);
      cursor = addCalendarDays(cursor, 1);
      guard += 1;
    }
  }
  return [...dates];
};

/** A read-only, owner-scoped snapshot. Opening a report must never drain or start synchronization. */
export const readPendingCudyrEpisodes = async (): Promise<PendingCudyrEpisode[]> => {
  const session = guardAuthoringSession({
    message: 'La sesión cambió durante la lectura de pendientes.',
  });
  const { ownerKey: owner, generation } = session.session;
  if (!owner || !generation) return [];
  session.check();
  await ensureDbReady();
  session.check();
  if (isDatabaseInFallbackMode()) return [];
  const rows = await hospitalDB.syncQueue
    .where('[ownerKey+type]')
    .equals([owner, 'ARCHIVE_CUDYR'])
    .filter(row => row.status !== 'RETIRED')
    .toArray();
  session.check();
  return rows.map(row => {
    const payload = row.payload as CudyrArchiveOutboxPayload;
    const request = payload.request;
    const rangeDates = payload.contextAffectedRange
      ? expandIsoRange(payload.contextAffectedRange.from, payload.contextAffectedRange.to)
      : [];
    const contextUnknownBefore =
      payload.contextCaptured !== true &&
      typeof request.authorityDate === 'string' &&
      ISO_DAY_RE.test(request.authorityDate)
        ? request.authorityDate
        : undefined;
    return {
      clinicalEpisodeId:
        request.capture?.clinicalEpisodeId || request.evaluations[0]?.clinicalEpisodeId || '',
      dates: [
        ...new Set(
          [
            request.authorityDate,
            // R3-08, R4-05 & R13-02: Mirror server `cudyrHistoryFunctions.js` cross-day invalidation:
            // - A capture on D+1 proves absence for D, and its `sourcePlacements` or captured
            //   retroactive movement context can affect earlier nights across month boundaries.
            // - An annulment (`isDeleted`) or evening application (`appDate === owning`) on D+1
            //   disambiguates D's monthly Excel attribution across month boundaries.
            ...(request.capture ? [previousCensusIsoDay(request.authorityDate)] : []),
            ...collectPlacementAffectedDates(
              request.capture?.sourcePlacements,
              request.authorityDate
            ),
            ...rangeDates,
            ...request.evaluations.flatMap(item => {
              const owning = resolveCudyrOwningCensusDay(item.recordedAt) || '';
              if (!owning) return [];
              const appDate = Number.isFinite(Date.parse(item.recordedAt))
                ? getClinicalCalendarDateISO(new Date(item.recordedAt))
                : '';
              return item.isDeleted || (appDate && appDate === owning)
                ? [owning, previousCensusIsoDay(owning)]
                : [owning];
            }),
          ].filter(Boolean)
        ),
      ],
      ...(contextUnknownBefore ? { contextUnknownBefore } : {}),
    };
  });
};
