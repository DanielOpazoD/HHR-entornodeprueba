import { useEffect, useMemo, useRef, useState } from 'react';
import { useDailyRecordMeta } from '@/context/DailyRecordContext';
import { cudyrMonthlyIndicatorRange } from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import { cudyrIndicatorFirstSync } from '@/features/cudyr/indicator/cudyrIndicatorRefresh';
import type {
  CudyrIndicatorRead,
  CudyrIndicatorSummary,
} from '@/features/cudyr/indicator/cudyrIndicatorHistory';
import {
  hasCoherentIndicatorMetadata,
  hasInvalidNetworkOfficialVersion,
  isCachedIndicatorEntryStaleAgainstSharedCache,
  isReplyStaleAgainstSharedCache,
  type CachedIndicatorEntry,
} from '@/features/cudyr/indicator/cudyrIndicatorCacheStaleness';
import {
  readCudyrIndicatorSummary,
  readCudyrMonthProjection,
  type CudyrIndicatorMonthEntry,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { decodeOfficialCudyrReport } from '@/services/cudyr/cudyrOfficialReport';
import { cudyrReportCache } from '@/services/cudyr/cudyrReportCache';
import {
  isValidOfficialVersionString,
  isValidStrictIsoTimestamp,
} from '@/services/cudyr/cudyrReportCacheWatermarks';
import { loadCudyrReport } from '@/services/cudyr/cudyrReportLoader';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { authoringSessionScope, guardAuthoringSession } from '@/services/session/authoringSession';
import { getNextDay, getPreviousDay } from '@/utils/clinicalDayUtils';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';

export const clinicalIndicatorSlot = (at: Date): string => {
  const day = getClinicalCalendarDateISO(at);
  const yesterday = getPreviousDay(day);
  const pastNoon = at.getTime() >= cudyrApplicationClosesAt(yesterday);
  return `${day}:${pastNoon ? 'pm' : 'am'}`;
};

const degradeSummaryQuality = (
  summary: CudyrIndicatorSummary | null | undefined
): CudyrIndicatorSummary | null =>
  summary ? { ...summary, quality: 'Provisional' as const } : null;

const STORAGE_KEY = 'hhr_cudyr_indicator_cache_v1';
let indicatorSessionScope = '';
let indicatorCache = new Map<string, CachedIndicatorEntry>();

const resetIndicatorCache = () => {
  indicatorSessionScope = '';
  indicatorCache = new Map();
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* Storage cleanup failures must not block session transitions. */
  }
};

onSessionChange(resetIndicatorCache);

const ISO_DAY_EXACT = /^\d{4}-\d{2}-\d{2}$/;

const hasValidIndicatorCounts = (eligible: unknown, categorized: unknown): boolean =>
  typeof eligible === 'number' &&
  typeof categorized === 'number' &&
  Number.isInteger(eligible) &&
  eligible >= 0 &&
  Number.isInteger(categorized) &&
  categorized >= 0 &&
  categorized <= eligible;

const hasValidThroughDateForMonth = (through: unknown, month: string): boolean => {
  if (through === undefined || through === null) return true;
  if (typeof through !== 'string' || !ISO_DAY_EXACT.test(through)) return false;
  if (!through.startsWith(`${month}-`)) return false;
  const year = Number(through.slice(0, 4));
  const mon = Number(through.slice(5, 7));
  const day = Number(through.slice(8, 10));
  const dt = new Date(Date.UTC(year, mon - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() + 1 === mon && dt.getUTCDate() === day;
};

const loadSessionCache = (scope: string): Map<string, CachedIndicatorEntry> => {
  if (!scope) return new Map();
  if (indicatorSessionScope === scope) return indicatorCache;
  indicatorSessionScope = scope;
  indicatorCache = new Map();
  try {
    const raw = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (raw?.scope === scope && raw.entries && typeof raw.entries === 'object') {
      for (const [month, entry] of Object.entries(raw.entries)) {
        const value = entry as CachedIndicatorEntry;
        if (
          value &&
          typeof value.day === 'string' &&
          typeof value.firstSyncAt === 'string' &&
          value.summary &&
          (value.summary.quality === 'Oficial' || value.summary.quality === 'Provisional') &&
          hasValidThroughDateForMonth(value.summary.through, month) &&
          hasValidIndicatorCounts(value.summary.eligible, value.summary.categorized)
        ) {
          // R17-09, R18-07 & R27-06: Reject tampered `percentage`, non-ISO `through`, or contradictory metadata!
          const expectedPercentage = value.summary.eligible
            ? Math.round((100 * value.summary.categorized) / value.summary.eligible)
            : null;
          if (
            value.summary.percentage === expectedPercentage &&
            hasCoherentIndicatorMetadata(value)
          ) {
            indicatorCache.set(month, {
              ...value,
              summary: {
                ...value.summary,
                through:
                  typeof value.summary.through === 'string' ? value.summary.through : undefined,
              },
            });
          }
        }
      }
    }
  } catch {
    /* Ignore invalid local cache and read fresh from Firebase. */
  }
  return indicatorCache;
};

const saveSessionCache = (scope: string, map: Map<string, CachedIndicatorEntry>) => {
  if (!scope) return;
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ scope, entries: Object.fromEntries(map.entries()) })
    );
  } catch {
    /* Quota failures leave the in-memory cache usable. */
  }
};

const toIndicatorSummary = (
  entry: CudyrIndicatorMonthEntry,
  month: string
): CudyrIndicatorSummary => ({
  percentage: entry.eligible ? Math.round((100 * entry.categorized) / entry.eligible) : null,
  eligible: entry.eligible,
  categorized: entry.categorized,
  through:
    typeof entry.through === 'string' && hasValidThroughDateForMonth(entry.through, month)
      ? entry.through
      : undefined,
  quality: entry.quality === 'Oficial' ? 'Oficial' : 'Provisional',
});

const cacheKeyForSync = (
  scope: string,
  month: string,
  day: string,
  recordDate: string | undefined,
  completedAt: string,
  throughDate: string | undefined
): string => {
  const relevantCompletedAt =
    recordDate &&
    throughDate &&
    (recordDate.slice(0, 7) === month || recordDate === getNextDay(throughDate))
      ? completedAt
      : '';
  return cudyrIndicatorFirstSync(scope, month, day, relevantCompletedAt);
};

/**
 * Single-call monthly & annual indicator hook backed by `kind: 'indicator-summary'`.
 * Reuses the session's daily snapshot across census edits, focus changes, month navigation,
 * and remounts, while refreshing on the first completed sync of the day or a new clinical day.
 */
export const useCudyrYearIndicatorSummary = (
  selectedMonth: string,
  months: string[],
  now: Date
): {
  reads: Record<string, CudyrIndicatorRead>;
  through: Record<string, string>;
} => {
  const { date: recordDate, rayenCoverageCompletedAt } = useDailyRecordMeta();
  const day = getClinicalCalendarDateISO(now);
  const slot = clinicalIndicatorSlot(now);
  const scope = authoringSessionScope();

  const through = useMemo(() => {
    const dates: Record<string, string> = {};
    for (const value of months) {
      const range = cudyrMonthlyIndicatorRange(`${value}-01`, now);
      if (range) dates[value] = range.to;
    }
    return dates;
  }, [months, now]);

  const year = selectedMonth.slice(0, 4);
  const yearMonths = useMemo(
    () => months.filter(m => m.slice(0, 4) === year && m <= selectedMonth && Boolean(through[m])),
    [months, year, selectedMonth, through]
  );

  const syncMarkers = useMemo(() => {
    const markers: Record<string, string> = {};
    for (const m of yearMonths) {
      markers[m] = cacheKeyForSync(
        scope,
        m,
        day,
        recordDate,
        rayenCoverageCompletedAt || '',
        through[m]
      );
    }
    return markers;
  }, [scope, yearMonths, day, recordDate, rayenCoverageCompletedAt, through]);

  const syncSignature = yearMonths.map(m => `${m}:${syncMarkers[m] || ''}`).join('|');

  const sharedCacheForRender = scope ? cudyrReportCache(loadCudyrReport, scope, true) : null;
  const selfPropagatingRef = useRef(false);
  const readyMonthsRef = useRef<Set<string>>(new Set());
  const inFlightRef = useRef(false);
  const inFlightRetryCountRef = useRef(0);
  const [externalRefreshSeq, setExternalRefreshSeq] = useState(0);

  const [state, setState] = useState<{
    scope: string;
    reads: Record<string, CudyrIndicatorRead>;
  }>(() => {
    const cached = loadSessionCache(scope);
    const initial: Record<string, CudyrIndicatorRead> = {};
    for (const m of months) {
      const hit = cached.get(m);
      if (hit) {
        const stale = isCachedIndicatorEntryStaleAgainstSharedCache(m, hit, sharedCacheForRender);
        initial[m] = {
          summary: stale ? degradeSummaryQuality(hit.summary) : hit.summary,
          busy: false,
          error: '',
        };
      }
    }
    return { scope, reads: initial };
  });

  // R28-03, R29-02 & R30-01: Reconcile on monotonic `'superseded'` events and on external
  // invalidations of ready months (or at most once per in-flight `selectedMonth` read), preventing
  // repeated equivalent `partial` invalidations from abort-looping indefinitely!
  useEffect(() => {
    inFlightRetryCountRef.current = 0;
  }, [scope, selectedMonth, slot, syncSignature]);

  useEffect(() => {
    if (!scope || !sharedCacheForRender) return;
    const cached = loadSessionCache(scope);
    for (const m of yearMonths) {
      const hit = cached.get(m);
      if (
        hit &&
        hit.day === slot &&
        hit.firstSyncAt === (syncMarkers[m] || '') &&
        !isCachedIndicatorEntryStaleAgainstSharedCache(m, hit, sharedCacheForRender)
      ) {
        readyMonthsRef.current.add(m);
      }
    }
    return sharedCacheForRender.subscribeInvalidation((invalidatedMonth, reason) => {
      if (selfPropagatingRef.current) return;
      const isWildcard = invalidatedMonth === '*';
      const inYear = isWildcard || yearMonths.includes(invalidatedMonth);
      if (!inYear) return;
      const hadReady = isWildcard
        ? yearMonths.some(m => readyMonthsRef.current.has(m))
        : readyMonthsRef.current.has(invalidatedMonth);
      if (reason === 'superseded') {
        if (!hadReady && !inFlightRef.current) return;
      } else if (!hadReady) {
        const canRetryInFlight =
          inFlightRef.current &&
          (isWildcard || invalidatedMonth === selectedMonth) &&
          inFlightRetryCountRef.current < 1;
        if (!canRetryInFlight) return;
        inFlightRetryCountRef.current += 1;
      }
      if (isWildcard) readyMonthsRef.current.clear();
      else readyMonthsRef.current.delete(invalidatedMonth);
      setExternalRefreshSeq(seq => seq + 1);
    });
  }, [scope, sharedCacheForRender, yearMonths, selectedMonth, slot, syncMarkers]);

  const active = useRef<AbortController | null>(null);
  const storeForRender = loadSessionCache(scope);
  const isEntryFresh = (monthKey: string, hit: CachedIndicatorEntry | undefined): boolean =>
    Boolean(
      hit &&
      hit.day === slot &&
      hit.firstSyncAt === (syncMarkers[monthKey] || '') &&
      !isCachedIndicatorEntryStaleAgainstSharedCache(monthKey, hit, sharedCacheForRender)
    );
  const allFresh =
    Boolean(scope) &&
    yearMonths.length > 0 &&
    yearMonths.every(m => isEntryFresh(m, storeForRender.get(m)));

  useEffect(() => {
    if (!scope || !yearMonths.length || allFresh) return;
    const store = loadSessionCache(scope);

    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    inFlightRef.current = true;

    const guard = guardAuthoringSession({
      signal: controller.signal,
      message: 'La sesión cambió.',
    });

    const run = async () => {
      const sharedCache = cudyrReportCache(loadCudyrReport, scope, true);
      const isLiveFresh = (monthKey: string, hit: CachedIndicatorEntry | undefined): boolean =>
        Boolean(
          hit &&
          hit.day === slot &&
          hit.firstSyncAt === (syncMarkers[monthKey] || '') &&
          !isCachedIndicatorEntryStaleAgainstSharedCache(monthKey, hit, sharedCache)
        );
      // Preserve last good summaries while marking stale months as busy inside async callback.
      setState(prev => {
        const base = prev.scope === scope ? { ...prev.reads } : {};
        for (const m of yearMonths) {
          const hit = store.get(m);
          const fresh = isLiveFresh(m, hit);
          if (!fresh) {
            const staleAgainstShared = Boolean(
              hit && isCachedIndicatorEntryStaleAgainstSharedCache(m, hit, sharedCache)
            );
            const fallbackSummary = base[m]?.summary ?? hit?.summary ?? null;
            base[m] = {
              summary: staleAgainstShared
                ? degradeSummaryQuality(fallbackSummary)
                : fallbackSummary,
              busy: true,
              error: '',
            };
          } else if (hit) {
            base[m] = { summary: hit.summary, busy: false, error: '' };
          }
        }
        return { scope, reads: base };
      });
      const degradeMonthInStore = (monthKey: string): CudyrIndicatorSummary | null => {
        const prevSummary = store.get(monthKey)?.summary ?? null;
        const degradedSummary = degradeSummaryQuality(prevSummary);
        if (degradedSummary) {
          store.set(monthKey, { day: '', firstSyncAt: '', summary: degradedSummary });
        } else {
          store.delete(monthKey);
        }
        return degradedSummary;
      };
      const applyIndicatorReply = (
        reply: Awaited<ReturnType<typeof readCudyrIndicatorSummary>>,
        recoveringMissing: boolean,
        replyStartedAtSeq: number
      ) => {
        const nextReads: Record<string, CudyrIndicatorRead> = {};
        for (const m of yearMonths) {
          const entry = reply.months[m];
          // R25-03, R26-03 & R27-02: Never let a delayed older indicator reply overwrite React state
          // or `sessionStorage` when shared invalidation generations or watermarks displaced it!
          const staleAgainstShared = isReplyStaleAgainstSharedCache(
            m,
            entry,
            sharedCache,
            replyStartedAtSeq
          );
          if (staleAgainstShared) {
            readyMonthsRef.current.delete(m);
            const degradedSummary = degradeMonthInStore(m);
            nextReads[m] = {
              summary: degradedSummary,
              busy: false,
              error: 'El reporte cambió durante la consulta; vuelva a consultar.',
            };
          } else if (
            entry &&
            entry.state === 'ready' &&
            (entry.quality === 'Oficial' || entry.quality === 'Provisional') &&
            !hasInvalidNetworkOfficialVersion(entry.officialVersion) &&
            hasValidThroughDateForMonth(entry.through, m) &&
            hasValidIndicatorCounts(entry.eligible, entry.categorized)
          ) {
            const rawSummary = toIndicatorSummary(entry, m);
            // R27-02: While `needsFullRevalidation` is still pending, an indicator summary (which
            // does not verify full subcollection evidence) MUST NOT restore `Oficial`!
            const clampToProvisional =
              rawSummary.quality === 'Oficial' && sharedCache.needsFullRevalidation(m);
            const summary = clampToProvisional
              ? { ...rawSummary, quality: 'Provisional' as const }
              : rawSummary;
            const entryPolicyVersion: 2 | 3 | undefined =
              typeof entry.revision === 'number' && entry.revision >= 1
                ? 3
                : entry.revision === 0 && summary.quality === 'Oficial'
                  ? 2
                  : undefined;
            const trimmedVersion =
              typeof entry.officialVersion === 'string' ? entry.officialVersion.trim() : '';
            store.set(m, {
              day: slot,
              firstSyncAt: syncMarkers[m] || '',
              summary,
              cacheSeq: sharedCache.currentSeq(),
              ...(entryPolicyVersion ? { policyVersion: entryPolicyVersion } : {}),
              ...(typeof entry.revision === 'number' ? { revision: entry.revision } : {}),
              ...(trimmedVersion && !clampToProvisional ? { officialVersion: trimmedVersion } : {}),
            });
            readyMonthsRef.current.add(m);
            nextReads[m] = { summary, busy: false, error: '' };
          } else {
            // R13-09, R14-05 & R15-08: Immediately degrade freshness in store & React state!
            readyMonthsRef.current.delete(m);
            const degradedSummary = degradeMonthInStore(m);
            const willMaterialize =
              recoveringMissing && m !== selectedMonth && entry?.state === 'missing';
            nextReads[m] = {
              summary: degradedSummary,
              busy: willMaterialize,
              error: willMaterialize ? '' : 'No se pudo leer CUDYR',
            };
          }
        }
        saveSessionCache(scope, store);
        setState(prev => ({
          scope,
          reads: { ...(prev.scope === scope ? prev.reads : {}), ...nextReads },
        }));
      };
      // R20-02, R20-05, R21-02, R21-03 & R22-06: Invalidate Control's shared cache on `partial` /
      // missing-audit / `readIncomplete` / `data-loss` without displacing a newer Policy v2 official
      // (whether held in a single-month OR combined multi-month cache entry)!
      const isNewerConcurrentV2 = (targetMonth: string, sinceSeq: number): boolean =>
        sharedCache.hasNewerPolicyV2Since(targetMonth, sinceSeq);
      // R29-02: Suppress own broadcast ONLY for the currently active non-aborted execution that
      // will apply the response; an aborted run's delayed `onResponse` MUST notify the active mount!
      const withSelfPropagation = <T>(fn: () => T): T => {
        const isActiveRun = !controller.signal.aborted && active.current === controller;
        if (isActiveRun) selfPropagatingRef.current = true;
        try {
          return fn();
        } finally {
          if (isActiveRun) selfPropagatingRef.current = false;
        }
      };
      const invalidateSharedIfUncontested = (
        targetMonth: string,
        sinceSeq: number,
        evidenceOnly = false
      ) => {
        if (authoringSessionScope() !== scope || isNewerConcurrentV2(targetMonth, sinceSeq)) return;
        withSelfPropagation(() => {
          if (!evidenceOnly) sharedCache.invalidateIncompleteMonth(targetMonth);
          sharedCache.invalidateFullEvidence(targetMonth);
        });
      };
      const isDataLossError = (err: unknown): boolean => {
        const c =
          err && typeof err === 'object' && 'code' in err
            ? String((err as { code?: unknown }).code)
            : '';
        return c === 'functions/data-loss' || c === 'data-loss';
      };
      const propagateSummaryInvalidations = (raw: unknown, sinceSeq: number) => {
        if (
          authoringSessionScope() !== scope ||
          !raw ||
          typeof raw !== 'object' ||
          !('months' in raw) ||
          typeof (raw as { months?: unknown }).months !== 'object' ||
          !(raw as { months?: unknown }).months
        ) {
          return;
        }
        const monthsMap = (raw as { months: Record<string, CudyrIndicatorMonthEntry | undefined> })
          .months;
        // R23-06: Snapshot protected concurrent Policy v2 months BEFORE running any invalidation
        // so evicting a combined entry for an earlier month can never erase protection for a later month!
        const protectedV2Months = new Set(yearMonths.filter(m => isNewerConcurrentV2(m, sinceSeq)));
        const monthsToInvalidate = yearMonths.filter(m => {
          if (protectedV2Months.has(m)) return false;
          const entry = monthsMap[m];
          return (
            entry?.state === 'partial' ||
            (entry?.state === 'missing' && (m === selectedMonth || sharedCache.hasCachedMonth(m)))
          );
        });
        for (const m of monthsToInvalidate) {
          invalidateSharedIfUncontested(m, sinceSeq);
        }
        // R24-03, R27-01 & R29-05: Register BOTH authoritative Policy v3 revisions (`revision >= 1`)
        // AND Policy v2 official closures (`revision === 0, quality === 'Oficial'`) after validating
        // network `officialVersion` metadata!
        withSelfPropagation(() => {
          for (const m of yearMonths) {
            if (protectedV2Months.has(m)) continue;
            const entry = monthsMap[m];
            if (
              entry?.state !== 'ready' ||
              hasInvalidNetworkOfficialVersion(entry.officialVersion)
            ) {
              continue;
            }
            const cleanVer =
              typeof entry.officialVersion === 'string' ? entry.officialVersion.trim() : undefined;
            if (
              typeof entry.revision === 'number' &&
              Number.isInteger(entry.revision) &&
              entry.revision >= 1
            ) {
              sharedCache.observeAuthoritativeV3Revision(
                m,
                entry.revision,
                entry.quality === 'Oficial',
                sinceSeq,
                cleanVer
              );
            } else if (entry.revision === 0 && entry.quality === 'Oficial') {
              sharedCache.observeAuthoritativeV2Official(m, cleanVer, sinceSeq);
            }
          }
        });
      };
      let activeSummarySeq = sharedCache.currentSeq();
      let handledMaterializationDataLoss = false;
      try {
        const firstSummarySeq = sharedCache.currentSeq();
        activeSummarySeq = firstSummarySeq;
        let reply = await readCudyrIndicatorSummary(selectedMonth, guard, {
          onResponse: raw => propagateSummaryInvalidations(raw, firstSummarySeq),
        });
        propagateSummaryInvalidations(reply, firstSummarySeq);
        if (controller.signal.aborted || authoringSessionScope() !== scope) return;

        // If any prior month in the year has not been materialized in cudyrMonths yet,
        // materialize it once in bounded sequence so future loads are strictly 1 Function call.
        const missingPrior = yearMonths.filter(
          m => m !== selectedMonth && reply.months[m]?.state === 'missing'
        );
        // R14-05 & R15-08: Apply the ENTIRE first reply (both `ready` updates AND `missing`/`partial`
        // degradations) to `store`, `sessionStorage`, AND React state BEFORE async recovery starts!
        applyIndicatorReply(reply, missingPrior.length > 0, firstSummarySeq);

        if (missingPrior.length > 0) {
          for (const missingMonth of missingPrior) {
            if (controller.signal.aborted || authoringSessionScope() !== scope) return;
            const matStartedAtSeq = sharedCache.currentSeq();
            const propagateIncomplete = (raw: unknown) => {
              if (
                authoringSessionScope() !== scope ||
                !raw ||
                typeof raw !== 'object' ||
                (raw as { policyVersion?: unknown }).policyVersion !== 3
              ) {
                return;
              }
              const rec = raw as {
                readIncomplete?: unknown;
                revision?: unknown;
                official?: { version?: unknown; savedAt?: unknown } | undefined;
              };
              const malformedOfficial = Boolean(
                rec.official &&
                (!isValidOfficialVersionString(rec.official.version) ||
                  !isValidStrictIsoTimestamp(rec.official.savedAt))
              );
              if (rec.readIncomplete === true || malformedOfficial) {
                invalidateSharedIfUncontested(missingMonth, matStartedAtSeq);
              } else if (
                typeof rec.revision === 'number' &&
                Number.isInteger(rec.revision) &&
                rec.revision >= 1
              ) {
                // R24-03 & R32-02: Register authoritative v3 revision observed during `missingPrior`
                // materialization ONLY after validating official version + strict ISO timestamp!
                withSelfPropagation(() => {
                  sharedCache.observeAuthoritativeV3Revision(
                    missingMonth,
                    rec.revision as number,
                    Boolean(rec.official),
                    matStartedAtSeq,
                    rec.official && isValidOfficialVersionString(rec.official.version)
                      ? rec.official.version.trim()
                      : undefined
                  );
                });
              }
            };
            try {
              const matReply = await readCudyrMonthProjection(
                { month: missingMonth, detail: 'control' },
                guard,
                { onResponse: propagateIncomplete }
              );
              propagateIncomplete(matReply);
              // R28-02 & R29-01: Validate and immediately commit a full Policy v2 official closure
              // via `sharedCache.put(decodedV2, { startedAtSeq: matStartedAtSeq })` — confirming
              // month range match AND clearing the indicator's own prior `fullRevalidationSeq` while
              // still rejecting any concurrent invalidation that occurred AFTER `matStartedAtSeq`!
              if (
                authoringSessionScope() === scope &&
                matReply?.policyVersion === 2 &&
                matReply.official?.state === 'ready'
              ) {
                if (
                  !isValidOfficialVersionString(matReply.official.version) ||
                  !isValidStrictIsoTimestamp(matReply.official.savedAt)
                ) {
                  invalidateSharedIfUncontested(missingMonth, matStartedAtSeq);
                } else {
                  const decodedV2 = await decodeOfficialCudyrReport(matReply.official);
                  if (
                    authoringSessionScope() === scope &&
                    isValidOfficialVersionString(decodedV2?.officialSnapshot?.version) &&
                    isValidStrictIsoTimestamp(decodedV2?.officialSnapshot?.savedAt) &&
                    decodedV2.from === `${missingMonth}-01` &&
                    decodedV2.to.slice(0, 7) === missingMonth
                  ) {
                    withSelfPropagation(() => {
                      sharedCache.put(decodedV2, { startedAtSeq: matStartedAtSeq });
                    });
                  } else if (authoringSessionScope() === scope) {
                    invalidateSharedIfUncontested(missingMonth, matStartedAtSeq);
                  }
                }
              }
            } catch (matErr) {
              if (isDataLossError(matErr)) {
                invalidateSharedIfUncontested(missingMonth, matStartedAtSeq, true);
                handledMaterializationDataLoss = true;
              }
              throw matErr;
            }
          }
          if (controller.signal.aborted || authoringSessionScope() !== scope) return;
          const secondSummarySeq = sharedCache.currentSeq();
          activeSummarySeq = secondSummarySeq;
          reply = await readCudyrIndicatorSummary(selectedMonth, guard, {
            onResponse: raw => propagateSummaryInvalidations(raw, secondSummarySeq),
          });
          propagateSummaryInvalidations(reply, secondSummarySeq);
          if (controller.signal.aborted || authoringSessionScope() !== scope) return;
          applyIndicatorReply(reply, false, secondSummarySeq);
        }
      } catch (caught) {
        // R20-02 & R21-03: Propagate `data-loss` from `readCudyrIndicatorSummary` BEFORE abort,
        // without re-invalidating healthy `selectedMonth` when a prior month materialization failed!
        if (!handledMaterializationDataLoss && isDataLossError(caught)) {
          invalidateSharedIfUncontested(selectedMonth, activeSummarySeq, true);
        }
        if (controller.signal.aborted || authoringSessionScope() !== scope) return;
        const message = caught instanceof Error ? caught.message : 'No se pudo leer CUDYR';
        setState(prev => {
          const base = prev.scope === scope ? { ...prev.reads } : {};
          for (const m of yearMonths) {
            const hit = store.get(m);
            const fresh = isLiveFresh(m, hit);
            if (!fresh) {
              const staleAgainstShared = Boolean(
                hit && isCachedIndicatorEntryStaleAgainstSharedCache(m, hit, sharedCache)
              );
              base[m] = {
                summary: staleAgainstShared
                  ? degradeSummaryQuality(hit?.summary)
                  : (hit?.summary ?? null),
                busy: false,
                error: message,
              };
            }
          }
          return { scope, reads: base };
        });
      } finally {
        if (active.current === controller) inFlightRef.current = false;
      }
    };

    void run();

    return () => {
      controller.abort();
      if (active.current === controller) inFlightRef.current = false;
    };
  }, [
    scope,
    selectedMonth,
    slot,
    syncSignature,
    yearMonths,
    syncMarkers,
    allFresh,
    externalRefreshSeq,
  ]);

  const effectiveReads: Record<string, CudyrIndicatorRead> =
    state.scope === scope ? { ...state.reads } : {};
  for (const m of yearMonths) {
    const hit = storeForRender.get(m);
    if (hit && isEntryFresh(m, hit)) {
      effectiveReads[m] = { summary: hit.summary, busy: false, error: '' };
    } else if (
      hit &&
      effectiveReads[m]?.summary?.quality === 'Oficial' &&
      isCachedIndicatorEntryStaleAgainstSharedCache(m, hit, sharedCacheForRender)
    ) {
      effectiveReads[m] = {
        ...effectiveReads[m],
        summary: degradeSummaryQuality(effectiveReads[m].summary),
      };
    }
  }

  return {
    reads: scope ? effectiveReads : {},
    through,
  };
};
