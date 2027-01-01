import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';
import { recordCudyrOperation } from '@/features/cudyr/report/cudyrOperationTelemetry';
import {
  applyLocalPendingCudyrOverlay,
  markLocalPendingReadIncomplete,
  sliceCudyrReportDataset,
} from '@/services/cudyr/cudyrMonthProjectionService';
import {
  cudyrReportCache,
  cudyrReportReadIncomplete,
  monthsSpannedByRange,
} from '@/features/cudyr/services/cudyrReportCache';
import { loadCudyrReport } from '@/features/cudyr/services/cudyrReportLoader';
import { authoringSessionScope } from '@/services/session/authoringSession';
import { readPendingCudyrEpisodes } from '@/features/cudyr/services/cudyrPendingRead';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';

const CACHE_FRESH_MS = 120_000;
const INCOMPLETE_ERROR = 'Lectura incompleta de Firebase.';
const INCOMPLETE_WITH_FALLBACK_ERROR =
  'Lectura incompleta de Firebase. Se conserva la copia anterior.';
const INVALIDATED_ERROR =
  'El estado del mes cambió o la lectura quedó incompleta; vuelva a consultar.';

const rangeOverlapsMonth = (from: string, to: string, month: string): boolean =>
  month === '*' || (from.slice(0, 7) <= month && to.slice(0, 7) >= month);

const markDatasetInvalidated = (dataset: CudyrReportDataset): CudyrReportDataset => ({
  ...dataset,
  officialSnapshot: undefined,
  readIncomplete: true,
  issues: [...new Set([...dataset.issues, INVALIDATED_ERROR])],
});

export const useCudyrReport = (
  initialDate: string,
  loader = loadCudyrReport,
  revision?: { date: string; version: string },
  refreshWindow = false
) => {
  const scope = authoringSessionScope();
  const isNative = loader === loadCudyrReport;
  const cacheOwner = isNative ? loadCudyrReport : loader;
  const persistCache = Boolean(scope) && isNative;

  // Report remembers the session scope it was read for; another session never sees it.
  const [held, setHeld] = useState<{ scope: string; data: CudyrReportDataset | null }>(() => ({
    scope,
    data: scope
      ? cudyrReportCache(cacheOwner, scope, persistCache).get(
          `${initialDate.slice(0, 7)}-01`,
          initialDate
        ) || null
      : null,
  }));
  const data = held.scope === scope ? held.data : null;
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  const active = useRef<AbortController | null>(null);
  const inFlightRange = useRef<{ month: string; from: string; to: string } | null>(null);
  const desiredRange = useRef<{ from: string; to: string }>({
    from: `${initialDate.slice(0, 7)}-01`,
    to: initialDate,
  });
  const handledDeadlineRef = useRef('');
  const revisions = useRef(new Map<string, string>());
  const mountedRead = useRef(false);
  const visibleData = useRef(data);
  useLayoutEffect(() => {
    visibleData.current = data;
  });

  const load = useCallback(
    async (from: string, to: string, reuse = false) => {
      const startedAt = performance.now();
      const month = from.slice(0, 7);
      const isSingleMonthPrefix = from === `${month}-01` && to.slice(0, 7) === month;
      desiredRange.current = { from, to };

      // Same-month navigation while an equivalent or wider month load is already in flight:
      // keep the shared request alive instead of aborting and restarting it.
      if (
        reuse &&
        isSingleMonthPrefix &&
        inFlightRange.current &&
        inFlightRange.current.month === month &&
        inFlightRange.current.from === from &&
        inFlightRange.current.to >= to &&
        active.current &&
        !active.current.signal.aborted
      ) {
        return;
      }

      active.current?.abort();
      const request = new AbortController();
      active.current = request;
      const store = cudyrReportCache(cacheOwner, scope, persistCache);
      const cached = scope ? store.get(from, to) : undefined;
      if (!reuse) store.requireVerification();
      setError('');

      const setData = (next: CudyrReportDataset | null) => setHeld({ scope, data: next });
      const visible = visibleData.current;
      const lastGood =
        cached ||
        (visible?.from === from && visible.to === to && !visible.readViewSnapshot ? visible : null);
      setData(lastGood);

      const loadedAt = Date.parse(cached?.loadedAt || cached?.generatedAt || '');
      const mustVerify =
        !reuse ||
        !cached ||
        !mountedRead.current ||
        Boolean(cached.cacheVerificationRequired) ||
        !Number.isFinite(loadedAt) ||
        Date.now() - loadedAt >= CACHE_FRESH_MS;
      mountedRead.current = true;

      if (!mustVerify && cached) {
        if (active.current === request) inFlightRange.current = null;
        recordCudyrOperation('cudyr_report_reuse', startedAt, 'success', {
          rowCount: cached.rows.length,
        });
        if (isNative && !cached.officialSnapshot) {
          // Keep export locked until local offline pending overlay finishes checking.
          setBusy(true);
          try {
            const pending = await readPendingCudyrEpisodes();
            if (
              request.signal.aborted ||
              active.current !== request ||
              authoringSessionScope() !== scope
            ) {
              return;
            }
            const freshCached = scope ? store.get(from, to) : undefined;
            if (!freshCached) {
              setData(markDatasetInvalidated(cached));
              setError(INVALIDATED_ERROR);
              return;
            }
            if (freshCached.officialSnapshot) {
              setData(freshCached);
              return;
            }
            setData(
              pending.length > 0 ? applyLocalPendingCudyrOverlay(freshCached, pending) : freshCached
            );
          } catch {
            if (
              request.signal.aborted ||
              active.current !== request ||
              authoringSessionScope() !== scope
            ) {
              return;
            }
            const freshCached = scope ? store.get(from, to) : undefined;
            setData(markLocalPendingReadIncomplete(freshCached || cached));
          } finally {
            if (
              !request.signal.aborted &&
              active.current === request &&
              authoringSessionScope() === scope
            ) {
              setBusy(false);
            }
          }
        } else {
          setBusy(false);
        }
        return;
      }

      const fallbackForDesiredRange = () => {
        const target = desiredRange.current;
        if (target.from === from && target.to !== to) {
          const targetCached = scope ? store.get(target.from, target.to) : undefined;
          if (targetCached) return targetCached;
          if (lastGood && lastGood.from <= target.from && lastGood.to >= target.to) {
            return sliceCudyrReportDataset(lastGood, target.from, target.to);
          }
        }
        return lastGood;
      };

      inFlightRange.current = { month, from, to };
      setBusy(true);
      try {
        let currentTo = to;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          inFlightRange.current = { month, from, to: currentTo };
          const readStartedAt = new Date().toISOString();
          const startedEpoch = scope ? store.epochFor(month) : undefined;
          const loaded = await loader(from, currentTo, request.signal);
          const result: CudyrReportDataset = {
            ...loaded,
            loadedAt: new Date().toISOString(),
          };
          if (
            request.signal.aborted ||
            active.current !== request ||
            authoringSessionScope() !== scope
          ) {
            return;
          }

          const incomplete = cudyrReportReadIncomplete(result);
          const target = desiredRange.current;
          const targetFitsResult =
            target.from === from && target.to <= result.to && target.to >= from;
          const checkDate = targetFitsResult ? target.to : currentTo;
          const latestObservedRevision = revisions.current.get(checkDate);
          const dayStatus = result.dayStatuses?.[checkDate];
          const dayIsImmutableConforme = dayStatus?.state === 'conforme' && !dayStatus.dirty;
          const returnedRevision = result.coverage.find(
            day => day.date === checkDate
          )?.recordVersion;
          const revisionMismatch =
            !incomplete &&
            !result.officialSnapshot &&
            !dayIsImmutableConforme &&
            Boolean(latestObservedRevision) &&
            returnedRevision !== undefined &&
            returnedRevision !== latestObservedRevision;

          if (revisionMismatch && attempt === 0) {
            if (targetFitsResult) currentTo = target.to;
            continue;
          }

          const stillStale = revisionMismatch && attempt === 1;
          if (incomplete || stillStale) {
            if (scope && incomplete) {
              for (const m of monthsSpannedByRange(from, currentTo)) store.invalidateMonth(m);
            }
            const fallback = fallbackForDesiredRange();
            const unverifiedBase = fallback
              ? fallback
              : targetFitsResult
                ? sliceCudyrReportDataset(result, target.from, target.to)
                : result;
            setData(markDatasetInvalidated(unverifiedBase));
            setError(
              stillStale
                ? 'El censo de este día aún tiene cambios pendientes de sincronizar en Firebase. Vuelva a consultar antes de exportar.'
                : fallback
                  ? INCOMPLETE_WITH_FALLBACK_ERROR
                  : result.issues[0] || INCOMPLETE_ERROR
            );
            recordCudyrOperation('cudyr_report_read', startedAt, 'failed');
            return;
          }

          // Cache clean result when the loader itself did not already populate the full month.
          let supersededByCache = false;
          if (scope && !result.localPendingApplied) {
            const fullCached =
              from.slice(0, 7) === currentTo.slice(0, 7) ? store.getFullMonth(month) : undefined;
            const alreadyFreshFull = Boolean(
              isNative &&
              fullCached &&
              !fullCached.cacheVerificationRequired &&
              fullCached.policyVersion === 3 &&
              fullCached.monthRevision === result.monthRevision
            );
            if (alreadyFreshFull) {
              if (startedEpoch !== undefined && store.epochFor(month) !== startedEpoch) {
                supersededByCache = true;
              }
            } else if (
              !store.put({ ...result, readStartedAt } as CudyrReportDataset, startedEpoch)
            ) {
              supersededByCache = true;
            }
          }

          if (supersededByCache) {
            const fallback = fallbackForDesiredRange();
            setData(
              markDatasetInvalidated(
                fallback ||
                  (targetFitsResult
                    ? sliceCudyrReportDataset(result, target.from, target.to)
                    : result)
              )
            );
            setError(INVALIDATED_ERROR);
            recordCudyrOperation('cudyr_report_read', startedAt, 'failed');
            return;
          }

          const displayed = targetFitsResult
            ? sliceCudyrReportDataset(result, target.from, target.to)
            : result;
          setData(displayed);
          setError('');
          recordCudyrOperation('cudyr_report_read', startedAt, 'success', {
            rowCount: displayed.rows.length,
          });
          return;
        }
      } catch (caught) {
        if (
          request.signal.aborted ||
          active.current !== request ||
          authoringSessionScope() !== scope
        ) {
          return;
        }
        if (scope) store.requireVerification();
        const fallback = fallbackForDesiredRange();
        setData(fallback);
        setError(caught instanceof Error ? caught.message : 'No se pudo leer el reporte.');
        recordCudyrOperation('cudyr_report_read', startedAt, 'failed');
      } finally {
        const isCurrent = active.current === request;
        if (isCurrent) inFlightRange.current = null;
        if (!request.signal.aborted && isCurrent) setBusy(false);
      }
    },
    [loader, scope, isNative, cacheOwner, persistCache]
  );

  useEffect(() => {
    revisions.current.clear();
    mountedRead.current = false;
    handledDeadlineRef.current = '';
  }, [scope, loader]);

  const revisionDate = revision?.date || '';
  const revisionVersion = revision?.version || '';
  const lastLoadKey = useRef<{
    from: string;
    to: string;
    scope: string;
    loader: typeof loadCudyrReport;
    load: typeof load;
  } | null>(null);

  useEffect(() => {
    const from = `${initialDate.slice(0, 7)}-01`;
    const to = initialDate;
    const store = cudyrReportCache(cacheOwner, scope, persistCache);
    let revisionChanged = false;
    if (revisionDate && revisionVersion) {
      const previous = revisions.current.get(revisionDate);
      const existing = store.get(`${revisionDate.slice(0, 7)}-01`, revisionDate);
      const official = existing?.officialSnapshot;
      const dayConforme =
        existing?.dayStatuses?.[revisionDate]?.state === 'conforme' &&
        !existing.dayStatuses[revisionDate]?.dirty;
      if (
        !official &&
        !dayConforme &&
        ((previous !== undefined && previous !== revisionVersion) ||
          store.hasDifferentRevision(revisionDate, revisionVersion))
      ) {
        store.requireVerification();
        revisionChanged = true;
      }
      revisions.current.set(revisionDate, revisionVersion);
    }

    const prev = lastLoadKey.current;
    const rangeChanged =
      !prev ||
      prev.from !== from ||
      prev.to !== to ||
      prev.scope !== scope ||
      prev.loader !== loader ||
      prev.load !== load;
    const cached = scope ? store.get(from, to) : undefined;
    const loadedAt = Date.parse(cached?.loadedAt || cached?.generatedAt || '');
    const cacheExpired =
      !inFlightRange.current &&
      Boolean(
        !cached || cached.cacheVerificationRequired || Date.now() - loadedAt >= CACHE_FRESH_MS
      );

    if (rangeChanged || revisionChanged || cacheExpired) {
      lastLoadKey.current = { from, to, scope, loader, load };
      void load(from, to, true);
    }
  }, [initialDate, load, revisionDate, revisionVersion, loader, scope, cacheOwner, persistCache]);

  // React to shared cache invalidation or cross-view revalidation broadcasts.
  useEffect(() => {
    if (!scope) return;
    const store = cudyrReportCache(cacheOwner, scope, persistCache);
    return store.subscribeInvalidation((invalidatedMonth, kind) => {
      const current = visibleData.current;
      if (current && rangeOverlapsMonth(current.from, current.to, invalidatedMonth)) {
        const invalidated = markDatasetInvalidated(current);
        visibleData.current = invalidated;
        setHeld(prev => {
          const live = prev.scope === scope ? prev.data : null;
          if (!live || !rangeOverlapsMonth(live.from, live.to, invalidatedMonth)) return prev;
          return { scope, data: markDatasetInvalidated(live) };
        });
        if (kind === 'invalidated') setError(INVALIDATED_ERROR);
      }
      if (kind === 'revalidate') {
        void load(desiredRange.current.from, desiredRange.current.to, false);
      }
    });
  }, [cacheOwner, scope, persistCache, load]);

  useEffect(() => {
    return () => {
      active.current?.abort();
      inFlightRange.current = null;
      lastLoadKey.current = null;
    };
  }, [scope, loader]);

  // Refresh the report once when a pending day crosses its 11:59 Rapa Nui application closure.
  const generatedAt = data?.generatedAt;
  const from = data?.from;
  const to = data?.to;
  const coverageDatesKey = data?.coverage ? data.coverage.map(day => day.date).join(',') : '';
  const nextDeadlineMs = useMemo(() => {
    if (!refreshWindow || !coverageDatesKey || !generatedAt) return null;
    const generated = Date.parse(generatedAt);
    if (!Number.isFinite(generated)) return null;
    let earliest: number | null = null;
    for (const date of coverageDatesKey.split(',')) {
      if (!date) continue;
      const deadline = cudyrApplicationClosesAt(date);
      if (deadline > generated && (earliest === null || deadline < earliest)) {
        earliest = deadline;
      }
    }
    return earliest;
  }, [refreshWindow, coverageDatesKey, generatedAt]);

  useEffect(() => {
    if (!refreshWindow || nextDeadlineMs === null || !from || !to) return;
    const deadlineKey = `${from}:${to}:${nextDeadlineMs}`;

    let timer: number | undefined;
    const checkDeadline = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (nextDeadlineMs <= now) {
        if (handledDeadlineRef.current === deadlineKey) return;
        handledDeadlineRef.current = deadlineKey;
        void load(from, to);
        return;
      }
      timer = window.setTimeout(checkDeadline, Math.min(nextDeadlineMs - now, 2_147_483_647));
    };
    checkDeadline();
    document.addEventListener('visibilitychange', checkDeadline);
    window.addEventListener('focus', checkDeadline);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', checkDeadline);
      window.removeEventListener('focus', checkDeadline);
    };
  }, [refreshWindow, nextDeadlineMs, from, to, load]);

  return { data, busy, error, load };
};
