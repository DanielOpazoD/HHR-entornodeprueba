import { useEffect, useMemo, useRef, useState } from 'react';
import { useDailyRecordMeta } from '@/context/DailyRecordContext';
import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';
import type {
  CudyrIndicatorRead,
  CudyrIndicatorSummary,
} from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import { cudyrIndicatorFirstSync } from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import { cudyrMonthlyIndicatorRange } from '@/features/cudyr/indicator/cudyrMonthlyIndicator';
import {
  readCudyrIndicatorSummary,
  readCudyrMonthProjection,
  type CudyrIndicatorMonthEntry,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { decodeOfficialCudyrReport } from '@/features/cudyr/services/cudyrOfficialReport';
import { cudyrReportCache } from '@/features/cudyr/services/cudyrReportCache';
import { loadCudyrReport } from '@/features/cudyr/services/cudyrReportLoader';
import { authoringSessionScope, guardAuthoringSession } from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import { getNextDay, getPreviousDay } from '@/utils/clinicalDayUtils';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';

interface CachedIndicatorEntry {
  day: string;
  firstSyncAt: string;
  cacheEpoch?: number;
  summary: CudyrIndicatorSummary;
}

const STORAGE_KEY = 'hhr_cudyr_indicator_cache_v1';
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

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

export const clinicalIndicatorSlot = (at: Date): string => {
  const day = getClinicalCalendarDateISO(at);
  const yesterday = getPreviousDay(day);
  const pastNoon = at.getTime() >= cudyrApplicationClosesAt(yesterday);
  return `${day}:${pastNoon ? 'pm' : 'am'}`;
};

const hasValidCounts = (eligible: unknown, categorized: unknown): boolean =>
  typeof eligible === 'number' &&
  typeof categorized === 'number' &&
  Number.isInteger(eligible) &&
  eligible >= 0 &&
  Number.isInteger(categorized) &&
  categorized >= 0 &&
  categorized <= eligible;

const hasValidThroughDate = (through: unknown, month: string): boolean => {
  if (through === undefined || through === null) return true;
  if (typeof through !== 'string' || !ISO_DAY_RE.test(through) || !through.startsWith(`${month}-`))
    return false;
  const [year = 0, mon = 0, day = 0] = through.split('-').map(Number);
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
    if (raw?.scope !== scope || !raw.entries || typeof raw.entries !== 'object')
      return indicatorCache;
    for (const [month, entry] of Object.entries(raw.entries)) {
      const value = entry as Partial<CachedIndicatorEntry>;
      const s = value?.summary;
      if (
        typeof value?.day !== 'string' ||
        typeof value?.firstSyncAt !== 'string' ||
        !s ||
        (s.quality !== 'Oficial' && s.quality !== 'Provisional') ||
        !hasValidCounts(s.eligible, s.categorized) ||
        !hasValidThroughDate(s.through, month)
      ) {
        continue;
      }
      const expectedPct = s.eligible ? Math.round((100 * s.categorized) / s.eligible) : null;
      if (s.percentage !== expectedPct) continue;
      indicatorCache.set(month, {
        day: value.day,
        firstSyncAt: value.firstSyncAt,
        ...(typeof value.cacheEpoch === 'number' ? { cacheEpoch: value.cacheEpoch } : {}),
        summary: {
          ...s,
          through: typeof s.through === 'string' ? s.through : undefined,
        },
      });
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
    typeof entry.through === 'string' && hasValidThroughDate(entry.through, month)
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

const isEntryFresh = (
  hit: CachedIndicatorEntry | undefined,
  slot: string,
  syncMarker: string,
  currentEpoch: number
): boolean =>
  Boolean(
    hit &&
    hit.day === slot &&
    hit.firstSyncAt === syncMarker &&
    (hit.cacheEpoch ?? 0) === currentEpoch
  );

const isDataLossError = (error: unknown): boolean => {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  return code === 'functions/data-loss' || code === 'data-loss';
};

/**
 * Single-call monthly & annual indicator hook backed by `kind: 'indicator-summary'`.
 * Reuses the session's daily snapshot across census edits, focus changes, month navigation,
 * and remounts, while refreshing on the first completed sync of the day, a new Rapa Nui slot,
 * or explicit cache invalidation.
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
  const sharedCache = scope ? cudyrReportCache(loadCudyrReport, scope, true) : null;
  const selfInvalidatingRef = useRef(false);
  const [refreshSeq, setRefreshSeq] = useState(0);

  const [state, setState] = useState<{
    scope: string;
    reads: Record<string, CudyrIndicatorRead>;
  }>(() => {
    const cached = loadSessionCache(scope);
    const initial: Record<string, CudyrIndicatorRead> = {};
    for (const m of months) {
      const hit = cached.get(m);
      if (hit) initial[m] = { summary: hit.summary, busy: false, error: '' };
    }
    return { scope, reads: initial };
  });

  // Evict stale indicator months when another view invalidates or revalidates the shared cache.
  useEffect(() => {
    if (!scope || !sharedCache) return;
    return sharedCache.subscribeInvalidation((invalidatedMonth, kind) => {
      if (selfInvalidatingRef.current) return;
      const store = loadSessionCache(scope);
      const isWildcard = invalidatedMonth === '*';
      let changed = false;
      for (const m of [...store.keys()]) {
        if (isWildcard || m === invalidatedMonth) {
          store.delete(m);
          changed = true;
        }
      }
      if (changed) saveSessionCache(scope, store);
      const relevant = isWildcard || yearMonths.includes(invalidatedMonth);
      if (relevant && (changed || kind === 'revalidate')) {
        setRefreshSeq(seq => seq + 1);
      }
    });
  }, [scope, sharedCache, yearMonths]);

  const storeForRender = loadSessionCache(scope);
  const allFresh =
    Boolean(scope) &&
    yearMonths.length > 0 &&
    yearMonths.every(m =>
      isEntryFresh(
        storeForRender.get(m),
        slot,
        syncMarkers[m] || '',
        sharedCache?.indicatorEpochFor(m) ?? 0
      )
    );

  useEffect(() => {
    if (!scope || !yearMonths.length || allFresh) return;
    const store = loadSessionCache(scope);
    const cache = cudyrReportCache(loadCudyrReport, scope, true);
    const controller = new AbortController();
    const guard = guardAuthoringSession({
      signal: controller.signal,
      message: 'La sesión cambió.',
    });

    const invalidateShared = (month: string, dataLoss = false) => {
      if (authoringSessionScope() !== scope) return;
      selfInvalidatingRef.current = true;
      try {
        if (dataLoss) cache.requireFullAudit(month);
        else cache.invalidateMonth(month);
      } finally {
        selfInvalidatingRef.current = false;
      }
    };

    const invalidateOnSummaryResponse = (raw: unknown) => {
      if (authoringSessionScope() !== scope || !raw || typeof raw !== 'object') return;
      const monthsMap = (raw as { months?: Record<string, CudyrIndicatorMonthEntry> }).months;
      if (!monthsMap || typeof monthsMap !== 'object') return;
      for (const m of yearMonths) {
        const entry = monthsMap[m];
        if (
          entry &&
          (entry.state === 'partial' || !hasValidCounts(entry.eligible, entry.categorized))
        ) {
          invalidateShared(m);
        }
      }
    };

    const applyReply = (
      reply: Awaited<ReturnType<typeof readCudyrIndicatorSummary>>,
      keepMissingBusy: boolean,
      startedEpochs: Record<string, number>
    ) => {
      const nextReads: Record<string, CudyrIndicatorRead> = {};
      for (const m of yearMonths) {
        const entry = reply.months[m];
        const prevSummary = store.get(m)?.summary ?? null;
        if (cache.indicatorEpochFor(m) !== startedEpochs[m]) {
          store.delete(m);
          nextReads[m] = {
            summary: prevSummary,
            busy: false,
            error: 'El mes cambió durante la consulta.',
          };
          continue;
        }
        if (!entry || entry.state === 'missing') {
          store.delete(m);
          nextReads[m] = {
            summary: prevSummary,
            busy: keepMissingBusy && m !== selectedMonth,
            error: keepMissingBusy && m !== selectedMonth ? '' : 'Lectura incompleta de CUDYR.',
          };
          continue;
        }
        if (entry.state === 'partial' || !hasValidCounts(entry.eligible, entry.categorized)) {
          store.delete(m);
          invalidateShared(m);
          nextReads[m] = {
            summary: prevSummary,
            busy: false,
            error: 'Lectura incompleta de CUDYR.',
          };
          continue;
        }
        const summary = toIndicatorSummary(entry, m);
        store.set(m, {
          day: slot,
          firstSyncAt: syncMarkers[m] || '',
          cacheEpoch: startedEpochs[m] ?? cache.indicatorEpochFor(m),
          summary,
        });
        nextReads[m] = { summary, busy: false, error: '' };
      }
      saveSessionCache(scope, store);
      setState(prev => {
        const prevReads = prev.scope === scope ? prev.reads : {};
        const merged: Record<string, CudyrIndicatorRead> = { ...prevReads };
        for (const [m, read] of Object.entries(nextReads)) {
          merged[m] = {
            ...read,
            summary: read.summary ?? prevReads[m]?.summary ?? null,
          };
        }
        return { scope, reads: merged };
      });
    };

    const run = async () => {
      setState(prev => {
        const base = prev.scope === scope ? { ...prev.reads } : {};
        for (const m of yearMonths) {
          const hit = store.get(m);
          if (!isEntryFresh(hit, slot, syncMarkers[m] || '', cache.indicatorEpochFor(m))) {
            base[m] = {
              summary: base[m]?.summary ?? hit?.summary ?? null,
              busy: true,
              error: '',
            };
          } else if (hit) {
            base[m] = { summary: hit.summary, busy: false, error: '' };
          }
        }
        return { scope, reads: base };
      });

      let handledPriorDataLoss = false;
      try {
        const firstEpochs = Object.fromEntries(
          yearMonths.map(m => [m, cache.indicatorEpochFor(m)])
        );
        let reply = await readCudyrIndicatorSummary(selectedMonth, guard, {
          onResponse: invalidateOnSummaryResponse,
        });
        if (controller.signal.aborted || authoringSessionScope() !== scope) return;

        const missingPrior = yearMonths.filter(
          m => m !== selectedMonth && reply.months[m]?.state === 'missing'
        );
        applyReply(reply, missingPrior.length > 0, firstEpochs);

        if (missingPrior.length > 0) {
          for (const missingMonth of missingPrior) {
            if (controller.signal.aborted || authoringSessionScope() !== scope) return;
            const matEpoch = cache.epochFor(missingMonth);
            try {
              const matReply = await readCudyrMonthProjection(
                { month: missingMonth, detail: 'control' },
                guard,
                {
                  onResponse: raw => {
                    if (
                      authoringSessionScope() === scope &&
                      raw?.policyVersion === 3 &&
                      raw.readIncomplete === true
                    ) {
                      invalidateShared(missingMonth);
                    }
                  },
                }
              );
              if (
                authoringSessionScope() === scope &&
                matReply.policyVersion === 2 &&
                matReply.official.state === 'ready'
              ) {
                const decoded = await decodeOfficialCudyrReport(matReply.official);
                if (authoringSessionScope() === scope) cache.put(decoded, matEpoch);
              }
            } catch (matErr) {
              if (isDataLossError(matErr)) {
                invalidateShared(missingMonth, true);
                handledPriorDataLoss = true;
              }
              throw matErr;
            }
          }
          if (controller.signal.aborted || authoringSessionScope() !== scope) return;
          const secondEpochs = Object.fromEntries(
            yearMonths.map(m => [m, cache.indicatorEpochFor(m)])
          );
          reply = await readCudyrIndicatorSummary(selectedMonth, guard, {
            onResponse: invalidateOnSummaryResponse,
          });
          if (controller.signal.aborted || authoringSessionScope() !== scope) return;
          applyReply(reply, false, secondEpochs);
        }
      } catch (caught) {
        if (!handledPriorDataLoss && isDataLossError(caught)) invalidateShared(selectedMonth, true);
        if (controller.signal.aborted || authoringSessionScope() !== scope) return;
        const message = caught instanceof Error ? caught.message : 'No se pudo leer CUDYR';
        setState(prev => {
          const base = prev.scope === scope ? { ...prev.reads } : {};
          for (const m of yearMonths) {
            const hit = store.get(m);
            if (!isEntryFresh(hit, slot, syncMarkers[m] || '', cache.indicatorEpochFor(m))) {
              base[m] = {
                summary: hit?.summary ?? base[m]?.summary ?? null,
                busy: false,
                error: message,
              };
            }
          }
          return { scope, reads: base };
        });
      }
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [scope, selectedMonth, slot, syncSignature, yearMonths, syncMarkers, allFresh, refreshSeq]);

  const effectiveReads: Record<string, CudyrIndicatorRead> =
    state.scope === scope ? { ...state.reads } : {};
  for (const m of yearMonths) {
    const hit = storeForRender.get(m);
    if (
      hit &&
      isEntryFresh(hit, slot, syncMarkers[m] || '', sharedCache?.indicatorEpochFor(m) ?? 0)
    ) {
      effectiveReads[m] = { summary: hit.summary, busy: false, error: '' };
    }
  }

  return {
    reads: scope ? effectiveReads : {},
    through,
  };
};
