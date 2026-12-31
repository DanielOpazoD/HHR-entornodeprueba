import { recordCudyrOperation } from '@/features/cudyr/report/cudyrOperationTelemetry';
import { readCudyrReadView, saveCudyrReadView } from '@/features/cudyr/report/cudyrReadView';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';
import { loadCudyrReport } from '@/services/cudyr/cudyrReportLoader';
import { cudyrReportCache, cudyrReportReadIncomplete } from '@/services/cudyr/cudyrReportCache';
import { authoringSessionScope } from '@/services/session/authoringSession';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';

const dailyReadIsFresh = (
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
) => {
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

export const useCudyrReport = (
  initialDate: string,
  loader = loadCudyrReport,
  revision?: { date: string; version: string },
  refreshWindow = false,
  dailyRead?: { day: string; firstSyncAt: string }
) => {
  const scope = authoringSessionScope();
  const dailyDay = dailyRead?.day || '';
  const firstSyncAt = dailyRead?.firstSyncAt || '';
  const cache = () => cudyrReportCache(loader, scope, Boolean(scope) && loader === loadCudyrReport);
  // The report remembers the session scope it was read for; another session never sees it.
  const [held, setHeld] = useState<{ scope: string; data: CudyrReportDataset | null }>(() => ({
    scope,
    data: scope ? cache().get(initialDate.slice(0, 7) + '-01', initialDate) || null : null,
  }));
  const data = held.scope === scope ? held.data : null;
  const [busy, setBusy] = useState(() => !dailyReadIsFresh(held.data, dailyDay, firstSyncAt));
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const visibleData = useRef(data);
  useLayoutEffect(() => {
    visibleData.current = data;
  });
  const revisions = useRef(new Map<string, string>());
  const mountedRead = useRef(false);
  const load = useCallback(
    async (from: string, to: string, reuse = false) => {
      const startedAt = performance.now();
      active.current?.abort();
      const request = new AbortController();
      active.current = request;
      const store = cudyrReportCache(loader, scope, Boolean(scope) && loader === loadCudyrReport);
      const cached = scope ? store.get(from, to) : undefined;
      // Invalidate freshness, retaining the last good persisted copy if verification fails.
      if (!reuse) store.requireVerification();
      setError('');
      const setData = (next: CudyrReportDataset | null) => setHeld({ scope, data: next });
      const visible = visibleData.current;
      const lastGood =
        cached ||
        (visible?.from === from && visible.to === to && !visible.readViewSnapshot ? visible : null);
      setData(lastGood);
      const loadedAt = Date.parse(cached?.loadedAt || cached?.generatedAt || '');
      // The compact card keeps its daily snapshot; interactive verification remains unchanged.
      const mustVerify =
        !reuse ||
        !cached ||
        (dailyDay
          ? cached.cacheVerificationRequired || !dailyReadIsFresh(cached, dailyDay, firstSyncAt)
          : !mountedRead.current ||
            cached.cacheVerificationRequired ||
            Date.now() - loadedAt >= 120_000);
      mountedRead.current = true;
      if (!mustVerify) {
        if (active.current === request) inFlight.current = false;
        recordCudyrOperation('cudyr_report_reuse', startedAt, 'success', {
          rowCount: cached?.rows.length,
        });
        setBusy(false);
        return;
      }
      inFlight.current = true;
      setBusy(true);
      let authoritativeFinished = false;
      if (!lastGood && scope && loader === loadCudyrReport) {
        void readCudyrReadView(from, to, request.signal)
          .then(saved => {
            if (
              saved &&
              !authoritativeFinished &&
              !request.signal.aborted &&
              active.current === request &&
              authoringSessionScope() === scope
            ) {
              setData(saved);
            }
          })
          .catch(() => {
            /* Optional view unavailable: the authoritative read continues. */
          });
      }
      try {
        let retriedForRevision = '';
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const readStartedAt = new Date().toISOString();
          const revisionAtStart = revisions.current.get(to);
          const loaded = await loader(from, to, request.signal);
          const result = {
            ...loaded,
            readStartedAt,
            // The completed sync was already observed before this request began.
            // This proves ordering even when the clock serializes both times equally.
            indicatorSyncAt: dailyDay ? firstSyncAt : undefined,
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
          // Guard against the first-revision race: if a newer live census revision arrived
          // while this read was in flight, retry once and never certify stale coverage as verified.
          const latestObservedRevision = revisions.current.get(to);
          const returnedRevision = result.coverage.find(day => day.date === to)?.recordVersion;
          const revisionMismatch =
            !incomplete &&
            !result.officialSnapshot &&
            Boolean(
              latestObservedRevision &&
              returnedRevision &&
              returnedRevision !== latestObservedRevision
            );
          if (attempt === 0 && revisionMismatch && latestObservedRevision !== revisionAtStart) {
            retriedForRevision = latestObservedRevision!;
            if (scope) store.requireVerification();
            continue;
          }
          const stillStaleAfterRetry =
            attempt > 0 &&
            revisionMismatch &&
            Boolean(retriedForRevision) &&
            returnedRevision !== retriedForRevision;
          const unverified = incomplete || stillStaleAfterRetry;
          authoritativeFinished = true;
          if (scope) {
            if (unverified) store.requireVerification();
            if (!stillStaleAfterRetry) store.put(result);
          }
          recordCudyrOperation('cudyr_report_read', startedAt, unverified ? 'partial' : 'success', {
            rowCount: result.rows.length,
          });
          if (unverified) {
            setData(lastGood || result);
            setError(
              stillStaleAfterRetry
                ? 'El censo de este día aún tiene cambios pendientes de sincronizar en Firebase. Vuelva a consultar antes de exportar.'
                : lastGood
                  ? 'Lectura incompleta de Firebase. Se conserva la copia anterior.'
                  : 'Lectura incompleta de Firebase.'
            );
          } else {
            setData(result);
            if (loader === loadCudyrReport)
              void saveCudyrReadView(result)?.catch(() => {
                /* A read-view cache failure cannot invalidate clinical reads. */
              });
          }
          return;
        }
      } catch (caught) {
        if (
          !request.signal.aborted &&
          active.current === request &&
          authoringSessionScope() === scope
        ) {
          recordCudyrOperation('cudyr_report_read', startedAt, 'failed');
          store.requireVerification();
          setData(lastGood);
          setError(caught instanceof Error ? caught.message : 'No se pudo leer el reporte.');
        }
      } finally {
        authoritativeFinished = true;
        const isCurrent = active.current === request;
        if (isCurrent) inFlight.current = false;
        if (!request.signal.aborted && isCurrent) setBusy(false);
      }
    },
    [loader, scope, dailyDay, firstSyncAt]
  );
  useEffect(() => {
    revisions.current.clear();
    mountedRead.current = false;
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
    const from = initialDate.slice(0, 7) + '-01';
    const to = initialDate;
    const store = cudyrReportCache(loader, scope, Boolean(scope) && loader === loadCudyrReport);
    let revisionChanged = false;
    if (revisionDate && revisionVersion) {
      const previous = revisions.current.get(revisionDate);
      // Approved months freeze the repaired census. Their documentary revisions
      // are checked by the server probe, not by later dailyRecord refreshes.
      const official = store.get(revisionDate.slice(0, 7) + '-01', revisionDate)?.officialSnapshot;
      if (
        !official &&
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
    // Do not abort and restart an identical in-flight read when DailyRecordContext finishes
    // bootstrapping the newly selected day without a conflicting revision.
    const cached = scope ? store.get(from, to) : undefined;
    const loadedAt = Date.parse(cached?.loadedAt || cached?.generatedAt || '');
    const cacheExpired =
      !inFlight.current &&
      Boolean(!cached || cached.cacheVerificationRequired || Date.now() - loadedAt >= 120_000);
    if (rangeChanged || revisionChanged || cacheExpired) {
      lastLoadKey.current = { from, to, scope, loader, load };
      void load(from, to, true);
    }
  }, [initialDate, load, revisionDate, revisionVersion, loader, scope]);
  useEffect(() => {
    return () => {
      active.current?.abort();
      inFlight.current = false;
      lastLoadKey.current = null;
    };
  }, [scope, loader]);
  // A deadline changes what the server can verify, so refresh the report once at each closure.
  const generatedAt = data?.generatedAt;
  const from = data?.from;
  const to = data?.to;
  const coverage = data?.coverage;
  useEffect(() => {
    if (!refreshWindow || !coverage || !generatedAt || !from || !to) return;
    const generated = Date.parse(generatedAt);
    let deadlines = coverage
      .map(day => cudyrApplicationClosesAt(day.date))
      .filter(deadline => deadline > generated)
      .sort((a, b) => a - b);
    if (!deadlines.length) return;

    let timer: number | undefined;
    const checkDeadline = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (deadlines[0] !== undefined && deadlines[0] <= now) {
        deadlines = deadlines.filter(deadline => deadline > now);
        void load(from, to);
      }
      const next = deadlines[0];
      if (next !== undefined) {
        timer = window.setTimeout(checkDeadline, Math.min(next - now, 2_147_483_647));
      }
    };
    checkDeadline();
    document.addEventListener('visibilitychange', checkDeadline);
    window.addEventListener('focus', checkDeadline);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', checkDeadline);
      window.removeEventListener('focus', checkDeadline);
    };
  }, [refreshWindow, coverage, generatedAt, from, to, load]);
  return { data, busy, error, load };
};
