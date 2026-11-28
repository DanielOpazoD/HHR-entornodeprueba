import { recordCudyrOperation } from '@/features/cudyr/report/cudyrOperationTelemetry';
import { readCudyrReadView, saveCudyrReadView } from '@/features/cudyr/report/cudyrReadView';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { loadCudyrReport } from '@/services/cudyr/cudyrReportLoader';
import { cudyrReportCache, cudyrReportReadIncomplete } from '@/services/cudyr/cudyrReportCache';
import { authoringSessionScope } from '@/services/session/authoringSession';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';

const dailyReadIsFresh = (
  report:
    | (CudyrReportDataset & { readStartedAt?: string; indicatorSyncAt?: string })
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
          ? !dailyReadIsFresh(cached, dailyDay, firstSyncAt)
          : !mountedRead.current ||
            cached.cacheVerificationRequired ||
            Date.now() - loadedAt >= 120_000);
      mountedRead.current = true;
      if (!mustVerify) {
        recordCudyrOperation('cudyr_report_reuse', startedAt, 'success', {
          rowCount: cached?.rows.length,
        });
        setBusy(false);
        return;
      }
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
        const readStartedAt = new Date().toISOString();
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
          !request.signal.aborted &&
          active.current === request &&
          authoringSessionScope() === scope
        ) {
          authoritativeFinished = true;
          if (scope) {
            if (cudyrReportReadIncomplete(result)) store.requireVerification();
            store.put(result);
          }
          const incomplete = cudyrReportReadIncomplete(result);
          recordCudyrOperation('cudyr_report_read', startedAt, incomplete ? 'partial' : 'success', {
            rowCount: result.rows.length,
          });
          if (incomplete) {
            setData(lastGood || result);
            setError(
              lastGood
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
        if (!request.signal.aborted && active.current === request) setBusy(false);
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
  useEffect(() => {
    const store = cudyrReportCache(loader, scope, Boolean(scope) && loader === loadCudyrReport);
    if (revisionDate && revisionVersion) {
      const previous = revisions.current.get(revisionDate);
      // Approved months freeze the repaired census. Their documentary revisions
      // are checked by the server probe, not by later dailyRecord refreshes.
      const official = store.get(revisionDate.slice(0, 7) + '-01', revisionDate)?.officialSnapshot;
      if (
        !official &&
        ((previous !== undefined && previous !== revisionVersion) ||
          store.hasDifferentRevision(revisionDate, revisionVersion))
      )
        store.requireVerification();
      revisions.current.set(revisionDate, revisionVersion);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the cached copy decides at once whether this read must verify
    void load(initialDate.slice(0, 7) + '-01', initialDate, true);
    return () => active.current?.abort();
  }, [initialDate, load, revisionDate, revisionVersion, loader, scope]);
  // A report already closed when it was generated cannot cross another deadline.
  const watchDeadline = useMemo(() => {
    if (!refreshWindow || !data) return false;
    const asOf = new Date(data.generatedAt);
    if (!Number.isFinite(asOf.getTime())) return false;
    return data.coverage.some(day => resolveCudyrPendingStatus(day.date, asOf).phase !== 'overdue');
  }, [refreshWindow, data]);
  // Crossing the application deadline requires a real read, not a newer label on old data.
  useEffect(() => {
    if (!watchDeadline) return;
    const attempted = new Set<string>();
    const timer = window.setInterval(() => {
      const current = visibleData.current;
      if (!current) return;
      const newlyClosed = current.coverage.filter(
        day =>
          resolveCudyrPendingStatus(day.date, new Date(current.generatedAt)).phase !== 'overdue' &&
          resolveCudyrPendingStatus(day.date).phase === 'overdue' &&
          !attempted.has(day.date)
      );
      if (newlyClosed.length) {
        newlyClosed.forEach(day => attempted.add(day.date));
        void load(current.from, current.to);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [watchDeadline, load]);
  return { data, busy, error, load };
};
