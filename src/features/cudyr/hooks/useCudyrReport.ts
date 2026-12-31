import { recordCudyrOperation } from '@/features/cudyr/report/cudyrOperationTelemetry';
import { dailyReadIsFresh } from '@/features/cudyr/indicator/cudyrIndicatorCacheStaleness';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';
import { loadCudyrFullReport, loadCudyrReport } from '@/services/cudyr/cudyrReportLoader';
import {
  cudyrReportCache,
  cudyrReportReadIncomplete,
  monthsSpannedByRange,
  reduceCudyrReportInvalidation,
  stripDatasetEvidenceAndApprovals,
  stripDatasetOfficialApproval,
} from '@/services/cudyr/cudyrReportCache';
import {
  applyLocalPendingCudyrOverlay,
  markLocalPendingReadIncomplete,
  sliceCudyrReportDataset,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { getCudyrDataLossMonth } from '@/services/cudyr/cudyrPersistedRangeLoader';
import { readPendingCudyrEpisodes } from '@/services/storage/sync/cudyrPendingRead';
import { authoringSessionScope } from '@/services/session/authoringSession';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';

const isNativeLoader = (loader: typeof loadCudyrReport) =>
  loader === loadCudyrReport || loader === loadCudyrFullReport;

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
  const nativeLoader = isNativeLoader(loader);
  const cacheOwner = nativeLoader ? loadCudyrReport : loader;
  const persistCache = Boolean(scope) && nativeLoader;
  const cache = () => cudyrReportCache(cacheOwner, scope, persistCache);
  // The report remembers the session scope it was read for; another session never sees it.
  const [held, setHeld] = useState<{ scope: string; data: CudyrReportDataset | null }>(() => ({
    scope,
    data: scope ? cache().get(initialDate.slice(0, 7) + '-01', initialDate) || null : null,
  }));
  const data = held.scope === scope ? held.data : null;
  const [busy, setBusy] = useState(
    () =>
      !dailyReadIsFresh(held.data, dailyDay, firstSyncAt) ||
      Boolean(nativeLoader && held.data && !held.data.officialSnapshot)
  );
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const inFlightRange = useRef<{ month: string; from: string; to: string } | null>(null);
  const desiredRange = useRef<{ from: string; to: string }>({
    from: initialDate.slice(0, 7) + '-01',
    to: initialDate,
  });
  const handledDeadlineRef = useRef('');
  const visibleData = useRef(data);
  useLayoutEffect(() => {
    visibleData.current = data;
  });
  const revisions = useRef(new Map<string, string>());
  const mountedRead = useRef(false);

  const load = useCallback(
    async (from: string, to: string, reuse = false) => {
      const startedAt = performance.now();
      const month = from.slice(0, 7);
      const isSingleMonthPrefix = from === `${month}-01` && to.slice(0, 7) === month;
      desiredRange.current = { from, to };

      // Same-month navigation while an equivalent month load is already in flight:
      // keep the shared month request alive instead of aborting and restarting it.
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
      const isNative = isNativeLoader(loader);
      const store = cudyrReportCache(
        isNative ? loadCudyrReport : loader,
        scope,
        Boolean(scope) && isNative
      );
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
      const needsFullEvidence =
        (loader === loadCudyrFullReport &&
          Boolean(cached && cached.policyVersion === 3 && !cached.fullEvidenceLoaded)) ||
        Boolean(scope && monthsSpannedByRange(from, to).some(m => store.needsFullRevalidation(m)));
      // The compact card keeps its daily snapshot; interactive verification reuses fresh monthly cache.
      const mustVerify =
        !reuse ||
        !cached ||
        needsFullEvidence ||
        (dailyDay
          ? cached.cacheVerificationRequired || !dailyReadIsFresh(cached, dailyDay, firstSyncAt)
          : !mountedRead.current ||
            cached.cacheVerificationRequired ||
            Date.now() - loadedAt >= 120_000);
      mountedRead.current = true;
      if (!mustVerify) {
        if (active.current === request) inFlightRange.current = null;
        recordCudyrOperation('cudyr_report_reuse', startedAt, 'success', {
          rowCount: cached?.rows.length,
        });
        // Re-apply author-local offline pending overlay on cache reuse so newly queued
        // or drained local items are reflected without polluting the shared clean cache.
        if (isNative && cached && !cached.officialSnapshot) {
          // R16-01: Keep export locked (`busy: true`) until local pending queue resolves and
          // its overlay/error is applied to the visible copy!
          setBusy(true);
          const reuseStartedAtSeq = store.currentSeq();
          const resolveLatestCachedBase = () => {
            const spannedMonths = monthsSpannedByRange(cached.from, cached.to);
            // R30-02 & R31-02: Fail closed across ALL spanned months (single AND multi-month reuse)
            // BEFORE checking `latest` when evidence, incomplete, or explicit eviction occurred!
            let degraded = cached;
            for (const m of spannedMonths) {
              const evInvalid = store.evidenceInvalidatedSince(m, reuseStartedAtSeq);
              if (
                evInvalid ||
                store.incompleteInvalidatedSince(m, reuseStartedAtSeq) ||
                store.explicitlyEvictedSince(m, reuseStartedAtSeq)
              ) {
                const issue = evInvalid
                  ? 'Evidencia de auditoría incompleta; vuelva a consultar.'
                  : 'El estado del mes cambió durante la consulta; vuelva a consultar.';
                degraded = stripDatasetEvidenceAndApprovals(degraded, m, issue);
              }
            }
            if (degraded !== cached) return degraded;
            const singleMonth = spannedMonths.length === 1 ? spannedMonths[0]! : '';
            const latest = singleMonth ? store.getFullMonth(singleMonth) : undefined;
            if (!latest || latest.from > from || latest.to < to) return cached;
            const latestNeedsVerify = Boolean(
              (latest as { cacheVerificationRequired?: boolean }).cacheVerificationRequired
            );
            const invalidated = Boolean(singleMonth && store.needsFullRevalidation(singleMonth));
            // R4-09, R6-13, R7-09 & R16-03: Promote newer Policy v3 monthRevision or Policy v2
            // official report ONLY when not invalidated, and strip approvals/evidence on audit loss!
            const isNewerV2 =
              !latestNeedsVerify &&
              latest.policyVersion === 2 &&
              Boolean(latest.officialSnapshot) &&
              (cached.policyVersion !== 2 ||
                latest.officialSnapshot?.version !== cached.officialSnapshot?.version);
            const isHigherV3 =
              cached.policyVersion === 3 &&
              latest.policyVersion === 3 &&
              typeof latest.monthRevision === 'number' &&
              latest.monthRevision > (cached.monthRevision ?? -1);
            const isNewerV3 = !invalidated && !latestNeedsVerify && isHigherV3;
            const isDisplacedLegacy = Boolean(
              singleMonth &&
              cached.policyVersion !== 3 &&
              cached.policyVersion !== 2 &&
              !cached.officialSnapshot &&
              (store.hasAuthoritativeV3(singleMonth) ||
                store.supersededSince(singleMonth, reuseStartedAtSeq))
            );
            if (isNewerV2 || isNewerV3) return sliceCudyrReportDataset(latest, from, to);
            if (
              singleMonth &&
              (isHigherV3 ||
                isDisplacedLegacy ||
                (cached.fullEvidenceLoaded && !latest.fullEvidenceLoaded))
            ) {
              const issue =
                isHigherV3 || isDisplacedLegacy
                  ? 'El reporte cambió durante la consulta; vuelva a consultar.'
                  : 'Lectura incompleta de Firebase; vuelva a consultar.';
              return stripDatasetEvidenceAndApprovals(cached, singleMonth, issue);
            }
            return cached;
          };
          void readPendingCudyrEpisodes()
            .then(pending => {
              if (
                request.signal.aborted ||
                active.current !== request ||
                authoringSessionScope() !== scope
              ) {
                return;
              }
              const base = resolveLatestCachedBase();
              if (base.officialSnapshot) {
                setData(base);
                return;
              }
              if (pending.length > 0 || base !== cached) {
                setData(pending.length > 0 ? applyLocalPendingCudyrOverlay(base, pending) : base);
              }
            })
            .catch(() => {
              if (
                request.signal.aborted ||
                active.current !== request ||
                authoringSessionScope() !== scope
              ) {
                return;
              }
              const base = resolveLatestCachedBase();
              if (base.officialSnapshot) {
                setData(base);
                return;
              }
              setData(markLocalPendingReadIncomplete(base));
            })
            .finally(() => {
              if (
                !request.signal.aborted &&
                active.current === request &&
                authoringSessionScope() === scope
              ) {
                setBusy(false);
              }
            });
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
      const loadStartedAtSeq = scope ? store.currentSeq() : 0;
      setBusy(true);
      try {
        const currentFrom = from;
        let currentTo = to;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          inFlightRange.current = { month, from: currentFrom, to: currentTo };
          const readStartedAt = new Date().toISOString();
          const startedAtSeq = scope ? store.currentSeq() : undefined;
          const loaded = await loader(currentFrom, currentTo, request.signal);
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
          const target = desiredRange.current;
          const targetFitsResult =
            target.from === currentFrom && target.to <= result.to && target.to >= currentFrom;
          const checkDate = targetFitsResult ? target.to : currentTo;
          // Guard against stale census revisions for mutable days (both pre-existing and arriving
          // during flight); Policy v3 conforme days are immutable on the server.
          const latestObservedRevision = revisions.current.get(checkDate);
          const returnedDayStatus = result.dayStatuses?.[checkDate];
          const dayIsImmutableConforme =
            returnedDayStatus?.state === 'conforme' && !returnedDayStatus.dirty;
          const returnedRevision = result.coverage.find(
            day => day.date === checkDate
          )?.recordVersion;
          const revisionMismatch =
            !incomplete &&
            !result.officialSnapshot &&
            !dayIsImmutableConforme &&
            Boolean(
              latestObservedRevision &&
              returnedRevision &&
              returnedRevision !== latestObservedRevision
            );
          if (attempt === 0 && revisionMismatch) {
            currentTo = checkDate;
            if (scope) store.requireVerification();
            continue;
          }
          // P2-B: On attempt > 0, ANY mismatch against the latest observed revision is stale,
          // even if a newer revision arrived while the retry itself was in flight.
          const stillStaleAfterRetry = attempt > 0 && revisionMismatch;
          const unverified = incomplete || stillStaleAfterRetry;
          let newerFromCache: CudyrReportDataset | undefined;
          let putRejectedStale = false;
          if (scope) {
            if (unverified) store.requireVerification();
            if (!stillStaleAfterRetry) {
              const putResult = store.put(result, { startedAtSeq });
              if (!putResult.accepted) {
                if (putResult.newerCached) {
                  newerFromCache = putResult.newerCached;
                } else if (
                  putResult.supersededByWatermark ||
                  putResult.evictedV2 ||
                  putResult.invalidatedIncomplete ||
                  putResult.needsFullRevalidation
                ) {
                  putRejectedStale = true;
                }
              }
            }
          }
          // R3-07, R4-08 & R4-09: Never allow an older Policy v3 monthRevision (single-month or
          // combined multi-month) to roll back the displayed UI when the shared cache or visible
          // state already holds a strictly newer revision.
          const currentVisible = visibleData.current;
          const visibleIsNewerV3 =
            !newerFromCache &&
            currentVisible?.policyVersion === 3 &&
            result.policyVersion === 3 &&
            typeof currentVisible.monthRevision === 'number' &&
            typeof result.monthRevision === 'number' &&
            currentVisible.from.slice(0, 7) === result.from.slice(0, 7) &&
            currentVisible.to.slice(0, 7) === result.to.slice(0, 7) &&
            currentVisible.monthRevision > result.monthRevision;
          const authoritativeNewer =
            newerFromCache || (visibleIsNewerV3 ? currentVisible : undefined);
          const newerV3Invalidated = Boolean(
            scope &&
            authoritativeNewer?.policyVersion === 3 &&
            (Boolean(
              (authoritativeNewer as { cacheVerificationRequired?: boolean })
                .cacheVerificationRequired
            ) ||
              monthsSpannedByRange(authoritativeNewer.from, authoritativeNewer.to).some(m =>
                store.needsFullRevalidation(m)
              ))
          );
          if (putRejectedStale && !unverified && !authoritativeNewer) {
            const desiredFrom = targetFitsResult ? target.from : currentFrom;
            const desiredTo = targetFitsResult ? target.to : currentTo;
            const targetResult =
              targetFitsResult && target.to !== result.to
                ? sliceCudyrReportDataset(result, desiredFrom, desiredTo)
                : result;
            const degraded = stripDatasetEvidenceAndApprovals(
              targetResult,
              monthsSpannedByRange(result.from, result.to)
            );
            recordCudyrOperation('cudyr_report_read', startedAt, 'partial', {
              rowCount: degraded.rows.length,
            });
            setData(degraded);
            setError('El reporte cambió durante la consulta; vuelva a cargar el período.');
            return;
          }
          if (authoritativeNewer && !unverified) {
            const desiredFrom = targetFitsResult ? target.from : currentFrom;
            const desiredTo = targetFitsResult ? target.to : currentTo;
            if (newerV3Invalidated) {
              // R17-03: Never fall through and render a displaced older revision as verified
              // while a strictly newer cached v3 revision still requires verification!
              const targetResult =
                targetFitsResult && target.to !== result.to
                  ? sliceCudyrReportDataset(result, desiredFrom, desiredTo)
                  : result;
              const degraded = stripDatasetEvidenceAndApprovals(
                targetResult,
                monthsSpannedByRange(result.from, result.to)
              );
              recordCudyrOperation('cudyr_report_read', startedAt, 'partial', {
                rowCount: degraded.rows.length,
              });
              setData(degraded);
              setError('El reporte cambió durante la consulta; vuelva a cargar el período.');
              return;
            }
            const spansDesiredDates =
              authoritativeNewer.from <= desiredFrom && authoritativeNewer.to >= desiredTo;
            const newerCoversRange =
              spansDesiredDates &&
              !(
                desiredFrom.slice(0, 7) === desiredTo.slice(0, 7) &&
                authoritativeNewer.from.slice(0, 7) !== authoritativeNewer.to.slice(0, 7)
              );
            const newerHasRequiredEvidence =
              loader !== loadCudyrFullReport ||
              Boolean(
                authoritativeNewer.fullEvidenceLoaded || authoritativeNewer.policyVersion === 2
              );
            recordCudyrOperation(
              'cudyr_report_read',
              startedAt,
              newerCoversRange && newerHasRequiredEvidence ? 'success' : 'partial',
              { rowCount: authoritativeNewer.rows.length }
            );
            setData(
              newerCoversRange
                ? sliceCudyrReportDataset(authoritativeNewer, desiredFrom, desiredTo)
                : stripDatasetEvidenceAndApprovals(
                    spansDesiredDates
                      ? sliceCudyrReportDataset(authoritativeNewer, desiredFrom, desiredTo)
                      : authoritativeNewer,
                    monthsSpannedByRange(desiredFrom, desiredTo)
                  )
            );
            if (!newerCoversRange || !newerHasRequiredEvidence) {
              setError('El reporte cambió durante la consulta; vuelva a cargar el período.');
            } else {
              setError('');
            }
            return;
          }
          recordCudyrOperation('cudyr_report_read', startedAt, unverified ? 'partial' : 'success', {
            rowCount: result.rows.length,
          });
          if (unverified) {
            const rawFallback = fallbackForDesiredRange();
            // R8-07, R8-08, R9-15 & R12-18: Never fall back to a withdrawn official snapshot
            // (v2 OR v3, single-month OR combined) and never retain fullEvidenceLoaded after loss!
            const fallbackMonths = rawFallback
              ? monthsSpannedByRange(rawFallback.from, rawFallback.to)
              : [];
            const withdrewOfficialMonth = Boolean(
              rawFallback?.officialMonths?.some(om => !result.officialMonths?.includes(om))
            );
            const fallbackSuperseded = Boolean(
              scope &&
              rawFallback &&
              (fallbackMonths.some(m => store.supersededSince(m, loadStartedAtSeq)) ||
                (Boolean(rawFallback.officialSnapshot) && !result.officialSnapshot))
            );
            const eligibleFallback =
              (rawFallback?.policyVersion === 2 && result.policyVersion === 3) ||
              withdrewOfficialMonth
                ? null
                : rawFallback;
            const stripEvidence = Boolean(
              eligibleFallback &&
              ((loader === loadCudyrFullReport &&
                !result.fullEvidenceLoaded &&
                eligibleFallback.fullEvidenceLoaded) ||
                (scope &&
                  fallbackMonths.some(m => store.evidenceInvalidatedSince(m, loadStartedAtSeq))))
            );
            const fallback =
              eligibleFallback && (stripEvidence || fallbackSuperseded)
                ? {
                    ...fallbackMonths.reduce((acc, m) => {
                      const resultConfirmsSameOfficial =
                        Boolean(result.officialMonths?.includes(m)) &&
                        Boolean(eligibleFallback.officialMonths?.includes(m)) &&
                        (!eligibleFallback.officialMonthVersions?.[m] ||
                          eligibleFallback.officialMonthVersions[m] ===
                            result.officialMonthVersions?.[m]);
                      const shouldStripMonth =
                        store.evidenceInvalidatedSince(m, loadStartedAtSeq) ||
                        store.incompleteInvalidatedSince(m, loadStartedAtSeq) ||
                        (store.supersededSince(m, loadStartedAtSeq) &&
                          !resultConfirmsSameOfficial) ||
                        (loader === loadCudyrFullReport &&
                          !result.fullEvidenceLoaded &&
                          eligibleFallback.fullEvidenceLoaded &&
                          !result.officialMonths?.includes(m)) ||
                        (Boolean(eligibleFallback.officialSnapshot) && !result.officialSnapshot);
                      return shouldStripMonth ? stripDatasetOfficialApproval(acc, m) : acc;
                    }, eligibleFallback),
                    ...(stripEvidence
                      ? {
                          fullEvidenceLoaded: false,
                          observations: [],
                          captures: [],
                          dischargeAudit: [],
                        }
                      : {}),
                    readIncomplete: true,
                  }
                : eligibleFallback;
            const displayUnverified =
              fallback ||
              (targetFitsResult && target.to !== currentTo
                ? sliceCudyrReportDataset(result, target.from, target.to)
                : result);
            setData(displayUnverified);
            setError(
              stillStaleAfterRetry
                ? 'El censo de este día aún tiene cambios pendientes de sincronizar en Firebase. Vuelva a consultar antes de exportar.'
                : fallback
                  ? 'Lectura incompleta de Firebase. Se conserva la copia anterior.'
                  : 'Lectura incompleta de Firebase.'
            );
          } else {
            // If user navigated to an earlier day of the same month while this load was in flight,
            // slice cleanly to the latest desired prefix (preserving any local pending overlay).
            const sliced =
              targetFitsResult && target.to !== result.to
                ? sliceCudyrReportDataset(result, target.from, target.to)
                : result;
            // R11-16, R13-03 & R14-03: Clear transient superseded/evicted error raised during our
            // own reload, UNLESS incomplete OR audit/data-loss invalidation occurred concurrently
            // (affecting BOTH `control` AND `full` viewers!).
            const slicedMonths = monthsSpannedByRange(sliced.from, sliced.to);
            const incompleteInvalidatedInFlight = Boolean(
              scope && slicedMonths.some(m => store.incompleteInvalidatedSince(m, loadStartedAtSeq))
            );
            const auditInvalidatedInFlight = Boolean(
              scope && slicedMonths.some(m => store.evidenceInvalidatedSince(m, loadStartedAtSeq))
            );
            if (incompleteInvalidatedInFlight || auditInvalidatedInFlight) {
              const affected = slicedMonths.filter(
                m =>
                  store.incompleteInvalidatedSince(m, loadStartedAtSeq) ||
                  store.evidenceInvalidatedSince(m, loadStartedAtSeq)
              );
              setData(stripDatasetEvidenceAndApprovals(sliced, affected));
              setError(
                auditInvalidatedInFlight
                  ? 'Evidencia de auditoría incompleta en Firebase; vuelva a consultar.'
                  : 'Lectura incompleta de Firebase; vuelva a consultar.'
              );
            } else {
              setData(sliced);
              setError('');
            }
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
          const code =
            caught && typeof caught === 'object' && 'code' in caught
              ? String((caught as { code?: unknown }).code)
              : '';
          // R8-08, R10-12, R11-17 & R17-04: Integrity errors (`data-loss`) invalidate ONLY the
          // affected month(s) when per-month invalidation already ran inside the loader, so an
          // October `data-loss` in a Sep-Oct query never revokes September's official cache!
          const isDataLoss = code === 'functions/data-loss' || code === 'data-loss';
          const queriedMonths = monthsSpannedByRange(from, to);
          const loaderInvalidatedMonths = scope
            ? queriedMonths.filter(m => store.evidenceInvalidatedSince(m, loadStartedAtSeq))
            : [];
          // R23-05 & R24-06: Preserve the exact month that raised `data-loss` (even when skipped by
          // concurrent Policy v2 protection) so an October error NEVER invalidates healthy September!
          const errorOriginMonth = isDataLoss ? getCudyrDataLossMonth(caught) : undefined;
          const isProtectedV2Month = (m: string) =>
            Boolean(scope && store.hasNewerPolicyV2Since(m, loadStartedAtSeq));
          const dataLossTargetMonths =
            loaderInvalidatedMonths.length > 0
              ? loaderInvalidatedMonths
              : errorOriginMonth
                ? [errorOriginMonth]
                : queriedMonths;
          if (isDataLoss) {
            if (loaderInvalidatedMonths.length === 0) {
              for (const m of dataLossTargetMonths) {
                if (!isProtectedV2Month(m)) store.invalidateFullEvidence(m);
              }
            }
          } else {
            store.requireVerification();
          }
          const protectedV2Candidate =
            scope && queriedMonths.every(isProtectedV2Month)
              ? store.get(desiredRange.current.from, desiredRange.current.to) || null
              : null;
          // R25-05: Support BOTH single-month Policy v2 (`policyVersion: 2`) AND combined all-v2
          // ranges (`policyVersion: 3` with `officialMonthVersions` and no `monthRevisions[m]`)!
          const matchesProtectedV2Version = (
            candidate: CudyrReportDataset | null,
            m: string
          ): boolean => {
            if (!scope || !candidate || !isProtectedV2Month(m)) return false;
            const wm = store.getMonthWatermark(m);
            if (!wm || wm.policyVersion !== 2 || !wm.hasOfficial || !wm.officialVersion) {
              return false;
            }
            const single = candidate.from.slice(0, 7) === m && candidate.to.slice(0, 7) === m;
            const ver = single
              ? candidate.policyVersion === 2
                ? candidate.officialSnapshot?.version || ''
                : ''
              : candidate.officialMonths?.includes(m) && candidate.monthRevisions?.[m] === undefined
                ? candidate.officialMonthVersions?.[m] || ''
                : '';
            return ver === wm.officialVersion;
          };
          const rawCatchFallback =
            protectedV2Candidate &&
            ((protectedV2Candidate as { storedSeq?: number }).storedSeq ?? 0) > loadStartedAtSeq &&
            monthsSpannedByRange(protectedV2Candidate.from, protectedV2Candidate.to).every(m =>
              matchesProtectedV2Version(protectedV2Candidate, m)
            )
              ? protectedV2Candidate
              : fallbackForDesiredRange();
          const catchMonths = rawCatchFallback
            ? monthsSpannedByRange(rawCatchFallback.from, rawCatchFallback.to)
            : queriedMonths;
          // R24-05: A protected concurrent Policy v2 month only keeps its visible fallback approvals
          // when the fallback ACTUALLY carries that protected version (never restoring a displaced v2)!
          const fallbackMatchesProtectedV2 = (m: string): boolean =>
            matchesProtectedV2Version(rawCatchFallback, m);
          const isMonthEvidenceLost = (m: string) =>
            !isProtectedV2Month(m) &&
            (Boolean(scope && store.evidenceInvalidatedSince(m, loadStartedAtSeq)) ||
              (isDataLoss &&
                loaderInvalidatedMonths.length === 0 &&
                dataLossTargetMonths.includes(m)));
          const evidenceWasInvalidated = catchMonths.some(m => isMonthEvidenceLost(m));
          const isNewerProtectedV2Fallback = Boolean(
            scope &&
            rawCatchFallback &&
            !cudyrReportReadIncomplete(rawCatchFallback) &&
            rawCatchFallback.from <= desiredRange.current.from &&
            rawCatchFallback.to >= desiredRange.current.to &&
            catchMonths.every(m => fallbackMatchesProtectedV2(m))
          );
          const officialWasSuperseded = Boolean(
            scope &&
            rawCatchFallback &&
            !isNewerProtectedV2Fallback &&
            catchMonths.some(
              m =>
                !fallbackMatchesProtectedV2(m) &&
                (store.v2EvictedSince(m, loadStartedAtSeq) ||
                  store.supersededSince(m, loadStartedAtSeq) ||
                  isProtectedV2Month(m))
            )
          );
          // R15-06, R17-04, R23-05 & R24-05: Strip official & per-day approvals for affected OR displaced months!
          const affectedCatchMonths = isNewerProtectedV2Fallback
            ? []
            : catchMonths.filter(
                m =>
                  isMonthEvidenceLost(m) ||
                  (!fallbackMatchesProtectedV2(m) &&
                    (isProtectedV2Month(m) ||
                      store.v2EvictedSince(m, loadStartedAtSeq) ||
                      store.supersededSince(m, loadStartedAtSeq) ||
                      store.incompleteInvalidatedSince(m, loadStartedAtSeq)))
              );
          const catchFallback =
            (evidenceWasInvalidated || officialWasSuperseded) && rawCatchFallback
              ? evidenceWasInvalidated
                ? stripDatasetEvidenceAndApprovals(rawCatchFallback, affectedCatchMonths)
                : {
                    ...affectedCatchMonths.reduce(
                      (acc, m) => stripDatasetOfficialApproval(acc, m),
                      rawCatchFallback
                    ),
                    readIncomplete: true,
                  }
              : rawCatchFallback;
          setData(catchFallback);
          // R24-08: When the valid newer concurrent Policy v2 covers the entire desired range, clear
          // the displaced error from the obsolete request so the valid report remains verified/exportable!
          setError(
            isNewerProtectedV2Fallback
              ? ''
              : caught instanceof Error
                ? caught.message
                : 'No se pudo leer el reporte.'
          );
        }
      } finally {
        const isCurrent = active.current === request;
        if (isCurrent) inFlightRange.current = null;
        if (!request.signal.aborted && isCurrent) setBusy(false);
      }
    },
    [loader, scope, dailyDay, firstSyncAt]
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
    const from = initialDate.slice(0, 7) + '-01';
    const to = initialDate;
    const isNative = isNativeLoader(loader);
    const store = cudyrReportCache(
      isNative ? loadCudyrReport : loader,
      scope,
      Boolean(scope) && isNative
    );
    let revisionChanged = false;
    if (revisionDate && revisionVersion) {
      const previous = revisions.current.get(revisionDate);
      // Approved months and Policy v3 conforme days freeze their reconciled census.
      const existing = store.get(revisionDate.slice(0, 7) + '-01', revisionDate);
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
    // Do not abort and restart an identical in-flight read when DailyRecordContext finishes
    // bootstrapping the newly selected day without a conflicting revision.
    const cached = scope ? store.get(from, to) : undefined;
    const loadedAt = Date.parse(cached?.loadedAt || cached?.generatedAt || '');
    const cacheExpired =
      !inFlightRange.current &&
      Boolean(!cached || cached.cacheVerificationRequired || Date.now() - loadedAt >= 120_000);
    if (rangeChanged || revisionChanged || cacheExpired) {
      lastLoadKey.current = { from, to, scope, loader, load };
      void load(from, to, true);
    }
  }, [initialDate, load, revisionDate, revisionVersion, loader, scope]);

  // R9-12, R9-15, R11-09 & R13-08: Subscribe to shared cache invalidation events using
  // functional state updates AND centralized official-approval stripping so consecutive
  // invalidations (`incomplete` + `evidence`) compose cleanly without keeping stale badges!
  useEffect(() => {
    if (!scope) return;
    const store = cudyrReportCache(cacheOwner, scope, persistCache);
    return store.subscribeInvalidation((invalidatedMonth, reason, meta) => {
      const current = visibleData.current;
      if (!current) {
        if (reason === 'mutation')
          void load(desiredRange.current.from, desiredRange.current.to, false);
        return;
      }
      const preview = reduceCudyrReportInvalidation(current, invalidatedMonth, reason, meta);
      if (!preview) return;
      visibleData.current = preview.next;
      setHeld(prev => {
        const live = prev.scope === scope ? prev.data : null;
        if (!live) return prev;
        const applied = reduceCudyrReportInvalidation(live, invalidatedMonth, reason, meta);
        return applied ? { scope, data: applied.next } : prev;
      });
      if (reason === 'mutation') {
        void load(desiredRange.current.from, desiredRange.current.to, false);
        return;
      }
      setError(preview.error);
    });
  }, [cacheOwner, scope, persistCache, loader, load]);

  useEffect(() => {
    return () => {
      active.current?.abort();
      inFlightRange.current = null;
      lastLoadKey.current = null;
    };
  }, [scope, loader]);

  // A deadline changes what the server can verify, so refresh the report once at each closure.
  // Depend on the primitive `nextDeadlineMs` and guard by `handledDeadlineRef` so an in-flight
  // remote reload can never be aborted and retriggered in a loop when `cache.get()` allocates a new `coverage`.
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
