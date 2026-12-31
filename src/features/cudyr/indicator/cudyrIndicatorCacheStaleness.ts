import type { CudyrIndicatorSummary } from '@/features/cudyr/indicator/cudyrIndicatorHistory';
import type { CudyrIndicatorMonthEntry } from '@/services/cudyr/cudyrMonthProjectionService';
import type { cudyrReportCache } from '@/services/cudyr/cudyrReportCache';
import {
  isValidOfficialVersionString,
  type MonthWatermark,
} from '@/services/cudyr/cudyrReportCacheWatermarks';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

export interface CachedIndicatorEntry {
  day: string;
  firstSyncAt: string;
  summary: CudyrIndicatorSummary;
  policyVersion?: 2 | 3;
  revision?: number;
  officialVersion?: string;
  cacheSeq?: number;
}

export type SharedReportCacheHandle = ReturnType<typeof cudyrReportCache>;

/** R27-06 & R28-07: Validates joint policy/revision/quality/version coherence on restored `sessionStorage` entries. */
export const hasCoherentIndicatorMetadata = (value: CachedIndicatorEntry): boolean => {
  const { policyVersion, revision, officialVersion, cacheSeq, summary } = value;
  if (
    officialVersion !== undefined &&
    (typeof officialVersion !== 'string' || !officialVersion.trim())
  ) {
    return false;
  }
  if (
    cacheSeq !== undefined &&
    (typeof cacheSeq !== 'number' || !Number.isInteger(cacheSeq) || cacheSeq < 0)
  ) {
    return false;
  }
  if (policyVersion === 2) {
    return revision === 0 && summary.quality === 'Oficial';
  }
  if (policyVersion === 3) {
    return typeof revision === 'number' && Number.isInteger(revision) && revision >= 1;
  }
  if (policyVersion === undefined) {
    return (
      (revision === undefined || revision === 0) &&
      officialVersion === undefined &&
      summary.quality !== 'Oficial'
    );
  }
  return false;
};

/** R29-05 & R30-03: Rejects empty, whitespace-only, or non-string `officialVersion` on network replies. */
export const hasInvalidNetworkOfficialVersion = (value: unknown): boolean =>
  value !== undefined && !isValidOfficialVersionString(value);

/** R26-04, R27-02, R28-06, R28-07 & R29-04: True when a cached indicator summary is displaced by shared watermark OR invalidation generations. */
export const isCachedIndicatorEntryStaleAgainstSharedCache = (
  monthKey: string,
  hit: CachedIndicatorEntry,
  sharedCache: SharedReportCacheHandle | null
): boolean => {
  if (!sharedCache) return false;
  const hitSeq = typeof hit.cacheSeq === 'number' ? hit.cacheSeq : 0;
  if (
    sharedCache.evidenceInvalidatedSince(monthKey, hitSeq) ||
    sharedCache.incompleteInvalidatedSince(monthKey, hitSeq) ||
    sharedCache.explicitlyEvictedSince(monthKey, hitSeq) ||
    ((hit.policyVersion === 2 || hit.summary.quality === 'Oficial') &&
      sharedCache.v2EvictedSince(monthKey, hitSeq))
  ) {
    return true;
  }
  if (hit.summary.quality === 'Oficial' && sharedCache.needsFullRevalidation(monthKey)) {
    return true;
  }
  const wm: Readonly<MonthWatermark> | undefined = sharedCache.getMonthWatermark(monthKey);
  if (!wm) return false;
  if (!wm.hasOfficial && hit.summary.quality === 'Oficial') return true;
  if (wm.policyVersion === 3 && typeof wm.monthRevision === 'number') {
    if (hit.policyVersion !== 3 || typeof hit.revision !== 'number') return true;
    if (hit.revision < wm.monthRevision) return true;
    if (hit.revision === wm.monthRevision) {
      if ((hit.summary.quality === 'Oficial') !== wm.hasOfficial) return true;
      if (
        wm.hasOfficial &&
        wm.officialVersion &&
        (hit.officialVersion || '') !== wm.officialVersion
      ) {
        return true;
      }
    }
    return false;
  }
  if (wm.policyVersion === 2 && wm.hasOfficial) {
    if (hit.policyVersion !== 2) return true;
    if (hit.summary.quality !== 'Oficial') return true;
    if (wm.officialVersion && (hit.officialVersion || '') !== wm.officialVersion) {
      return true;
    }
    return false;
  }
  return false;
};

/** R25-03, R26-03, R27-02, R27-03, R28-04, R28-06, R28-07 & R30-03: True when a delayed indicator network reply is displaced by live invalidations or watermark. */
export const isReplyStaleAgainstSharedCache = (
  monthKey: string,
  entry: CudyrIndicatorMonthEntry | undefined,
  sharedCache: SharedReportCacheHandle,
  replyStartedAtSeq: number
): boolean => {
  if (!entry || entry.state !== 'ready') return false;
  const entryIsV3 = typeof entry.revision === 'number' && entry.revision >= 1;
  if (
    sharedCache.evidenceInvalidatedSince(monthKey, replyStartedAtSeq) ||
    sharedCache.incompleteInvalidatedSince(monthKey, replyStartedAtSeq) ||
    sharedCache.explicitlyEvictedSince(monthKey, replyStartedAtSeq) ||
    (!entryIsV3 && sharedCache.v2EvictedSince(monthKey, replyStartedAtSeq))
  ) {
    return true;
  }
  const wm = sharedCache.getMonthWatermark(monthKey);
  if (!wm) return false;
  const effectiveQuality =
    entry.quality === 'Oficial' && sharedCache.needsFullRevalidation(monthKey)
      ? 'Provisional'
      : entry.quality;
  const trimmedReplyVersion = isValidOfficialVersionString(entry.officialVersion)
    ? entry.officialVersion.trim()
    : '';
  if (
    effectiveQuality === 'Oficial' &&
    wm.hasOfficial &&
    wm.officialVersion &&
    !trimmedReplyVersion
  ) {
    return true;
  }
  if (wm.policyVersion === 3 && typeof wm.monthRevision === 'number') {
    if (entryIsV3) {
      if (entry.revision < wm.monthRevision) return true;
      if (entry.revision === wm.monthRevision) {
        if (effectiveQuality === 'Oficial' && !wm.hasOfficial) return true;
        if (
          effectiveQuality === 'Oficial' &&
          wm.hasOfficial &&
          wm.officialVersion &&
          wm.seq > replyStartedAtSeq &&
          trimmedReplyVersion !== wm.officialVersion
        ) {
          return true;
        }
      }
      return false;
    }
    return wm.seq > replyStartedAtSeq;
  }
  if (wm.policyVersion === 2 && wm.hasOfficial) {
    if (wm.seq > replyStartedAtSeq) {
      if (entryIsV3 || effectiveQuality !== 'Oficial') return true;
      if (wm.officialVersion && trimmedReplyVersion !== wm.officialVersion) {
        return true;
      }
    }
  }
  return false;
};

export const dailyReadIsFresh = (
  report:
    | (CudyrReportDataset & {
        readStartedAt?: string;
        indicatorSyncAt?: string;
        cacheVerificationRequired?: boolean;
      })
    | null
    | undefined,
  day: string,
  firstSyncAt: string
): boolean => {
  const startedAt = Date.parse(
    report?.readStartedAt || report?.loadedAt || report?.generatedAt || ''
  );
  return Boolean(
    day &&
    !report?.cacheVerificationRequired &&
    Number.isFinite(startedAt) &&
    getClinicalCalendarDateISO(new Date(startedAt)) === day &&
    (!firstSyncAt ||
      report?.indicatorSyncAt === firstSyncAt ||
      Date.parse(report?.readStartedAt || '') > Date.parse(firstSyncAt))
  );
};
