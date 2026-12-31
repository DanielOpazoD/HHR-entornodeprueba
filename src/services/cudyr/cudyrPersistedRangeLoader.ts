import {
  applyLocalPendingCudyrOverlay,
  combineCudyrMonthParts,
  hasProjectionContentMismatch as checkProjectionContentMismatch,
  markLocalPendingReadIncomplete,
  mergeCudyrMonthProjection,
  readCudyrMonthProjection,
  sliceCudyrReportDataset,
  type CudyrMonthProjectionV3Reply,
} from './cudyrMonthProjectionService';
import { decodeOfficialCudyrReport, probeOfficialCudyrReport } from './cudyrOfficialReport';
import {
  cudyrReportCache,
  cudyrReportReadIncomplete,
  stripDatasetEvidenceAndApprovals,
} from './cudyrReportCache';
import { collectValidatedKnownDays } from './cudyrReportCacheIntegrity';
import {
  classifyCudyrProjectionError,
  getCudyrDataLossMonth,
  isFullyOfficialCudyrRange,
  markCudyrDataLossMonth,
} from './cudyrReportCacheWatermarks';
export { getCudyrDataLossMonth };
import type { readPendingCudyrEpisodes } from '@/services/storage/sync/cudyrPendingRead';
import type { CudyrReportDataset } from '@/types/domain/cudyrReport';
import {
  authoringSessionScope,
  type AuthoringSessionGuard,
} from '@/services/session/authoringSession';
import { createScopedLogger } from '@/services/utils/loggerScope';

const cudyrReportLoaderLogger = createScopedLogger('CudyrReportLoader');

export interface LoadPersistedCudyrRangeParams {
  from: string;
  to: string;
  rangeMonths: string[];
  detail: 'control' | 'full';
  scope: string;
  cacheOwner: object;
  guard: AuthoringSessionGuard;
  readPending: typeof readPendingCudyrEpisodes;
}

/**
 * Single-call Policy v3 daily-persisted projection path (with transparent Policy v2 official
 * fallback) spanning 1..3 calendar months. Handles monotonic cache revalidation, audit evidence
 * invalidation generations, bidirectional v2/v3 concurrency ordering, and local pending overlays.
 */
export const loadPersistedCudyrRange = async ({
  from,
  to,
  rangeMonths,
  detail,
  scope,
  cacheOwner,
  guard,
  readPending,
}: LoadPersistedCudyrRangeParams): Promise<CudyrReportDataset | null> => {
  const { check } = guard;
  const cache = cudyrReportCache(cacheOwner, scope, Boolean(scope));
  const isDataLossError = (err: unknown): boolean => classifyCudyrProjectionError(err).isDataLoss;
  const canInvalidateUncontested = (monthKey: string, sinceSeq: number) =>
    Boolean(
      scope && authoringSessionScope() === scope && !cache.hasNewerPolicyV2Since(monthKey, sinceSeq)
    );
  const invalidateSameSessionDataLoss = (monthKey: string, sinceSeq: number) => {
    // R22-05 & R22-06: Never strip a newer concurrent Policy v2 official (single OR combined)!
    if (canInvalidateUncontested(monthKey, sinceSeq)) cache.invalidateFullEvidence(monthKey);
  };
  const invalidateSameSessionIncompleteIfUncontested = (monthKey: string, sinceSeq: number) => {
    if (!canInvalidateUncontested(monthKey, sinceSeq)) return;
    cache.invalidateIncompleteMonth(monthKey);
    cache.invalidateFullEvidence(monthKey);
  };
  const isBlockedV3Cached = (
    candidate: CudyrReportDataset | undefined,
    monthKey: string
  ): boolean =>
    Boolean(
      candidate?.policyVersion === 3 &&
      (Boolean((candidate as { cacheVerificationRequired?: boolean }).cacheVerificationRequired) ||
        cache.needsFullRevalidation(monthKey))
    );
  const isSingleMonthFor = (candidate: CudyrReportDataset | undefined, monthKey: string): boolean =>
    Boolean(
      candidate && candidate.from.slice(0, 7) === monthKey && candidate.to.slice(0, 7) === monthKey
    );
  const canPromoteCached = (
    candidate: CudyrReportDataset | undefined,
    monthKey: string,
    sFrom: string,
    sTo: string
  ): candidate is CudyrReportDataset => {
    const candSeq = (candidate as { storedSeq?: number } | undefined)?.storedSeq ?? 0;
    return Boolean(
      candidate &&
      isSingleMonthFor(candidate, monthKey) &&
      !isBlockedV3Cached(candidate, monthKey) &&
      !cache.explicitlyEvictedSince(monthKey, candSeq) &&
      !cache.incompleteInvalidatedSince(monthKey, candSeq) &&
      !cache.evidenceInvalidatedSince(monthKey, candSeq) &&
      !cache.hasSupersedingEntryForMonth(monthKey, candidate, candSeq) &&
      candidate.from <= sFrom &&
      candidate.to >= sTo &&
      (detail === 'control' || candidate.fullEvidenceLoaded || candidate.policyVersion === 2)
    );
  };
  const rangeBlocksLegacyFallback = () =>
    Boolean(
      scope &&
      rangeMonths.some(m => {
        const full = cache.getFullMonth(m);
        return (
          cache.hasAuthoritativeV3(m) ||
          full?.policyVersion === 3 ||
          (rangeMonths.length > 1 &&
            (cache.hasAuthoritativeMonth(m) || Boolean(full?.officialSnapshot)))
        );
      })
    );

  const loadOneMonthPersisted = async (
    targetMonth: string,
    sliceFrom: string,
    sliceTo: string,
    onSeqAdvance?: (seq: number) => void
  ) => {
    const startedAtSeq = cache.currentSeq();
    const monthNeedsFullReval = Boolean(scope && cache.needsFullRevalidation(targetMonth));
    const effectiveDetail: 'control' | 'full' = monthNeedsFullReval ? 'full' : detail;
    const cachedFull = scope ? cache.getFullMonth(targetMonth) : undefined;
    const canReuseCachedPayloads = Boolean(
      !monthNeedsFullReval &&
      cachedFull?.policyVersion === 3 &&
      cachedFull.dayStatuses &&
      (effectiveDetail === 'control' || cachedFull.fullEvidenceLoaded)
    );
    const { knownDays, cachedCoversAllKnownMonthDays } = await collectValidatedKnownDays(
      cachedFull,
      targetMonth,
      sliceTo,
      canReuseCachedPayloads,
      check
    );

    const hasProjectionContentMismatch = (
      v3Reply: CudyrMonthProjectionV3Reply,
      merged: CudyrReportDataset
    ) => checkProjectionContentMismatch(v3Reply, merged, check);

    /** R12-14, R17-01 & R18-01: Invalidate shared cache on `data-loss` or uncontested incomplete reply BEFORE transport/unmount `check()`, strictly within the same session scope. */
    const callProjectionGuarded = async (
      params: Parameters<typeof readCudyrMonthProjection>[0],
      callSinceSeq = startedAtSeq
    ) => {
      const effectiveParams =
        scope && cache.needsFullRevalidation(params.month)
          ? { month: params.month, detail: 'full' as const }
          : params;
      try {
        const res = await readCudyrMonthProjection(effectiveParams, guard, {
          onResponse: raw => {
            if (raw?.policyVersion === 3 && raw.readIncomplete) {
              invalidateSameSessionIncompleteIfUncontested(targetMonth, callSinceSeq);
            }
          },
        });
        if (res?.policyVersion === 3 && res.readIncomplete) {
          invalidateSameSessionIncompleteIfUncontested(targetMonth, callSinceSeq);
        }
        check();
        return res;
      } catch (err) {
        if (isDataLossError(err)) {
          markCudyrDataLossMonth(err, targetMonth);
          invalidateSameSessionDataLoss(targetMonth, callSinceSeq);
        }
        check();
        throw err;
      }
    };

    const markInconsistentProjection = (merged: CudyrReportDataset) =>
      stripDatasetEvidenceAndApprovals(
        merged,
        targetMonth,
        'Inconsistencia entre el resumen diario y las filas recibidas; vuelva a consultar.'
      );

    const failClosedStaleReply = (dataset: CudyrReportDataset, monthKey: string) =>
      stripDatasetEvidenceAndApprovals(
        dataset,
        monthKey,
        'El estado del mes cambió durante la consulta; vuelva a consultar.'
      );

    // R10-15, R11-18 & R12-14: Shared guard ensuring an older incomplete v3 reply NEVER evicts a
    // newer Policy v2 official snapshot while invalidating ALL overlapping mounted hooks (`control` & `full`)!
    const handleIncompleteV3Reply = (
      merged: CudyrReportDataset,
      sinceSeq: number
    ): CudyrReportDataset => {
      check();
      const concurrentLatest = scope ? cache.getFullMonth(targetMonth) : undefined;
      if (
        concurrentLatest?.policyVersion === 2 &&
        concurrentLatest.officialSnapshot &&
        (concurrentLatest.storedSeq ?? 0) > sinceSeq
      ) {
        onSeqAdvance?.(concurrentLatest.storedSeq ?? sinceSeq);
        return sliceCudyrReportDataset(concurrentLatest, sliceFrom, sliceTo);
      }
      if (scope && cache.hasNewerPolicyV2Since(targetMonth, sinceSeq)) {
        return sliceCudyrReportDataset(
          stripDatasetEvidenceAndApprovals(merged, targetMonth),
          sliceFrom,
          sliceTo
        );
      }
      cache.invalidateIncompleteMonth(targetMonth);
      // R15-01 & R15-05: Always require full revalidation (even when detected via Control) AND
      // strip any official/per-day approval markers from the returned incomplete dataset!
      cache.invalidateFullEvidence(targetMonth);
      return sliceCudyrReportDataset(
        stripDatasetEvidenceAndApprovals(merged, targetMonth),
        sliceFrom,
        sliceTo
      );
    };
    let reply: Awaited<ReturnType<typeof readCudyrMonthProjection>> | null = null;
    try {
      reply = await readCudyrMonthProjection(
        {
          month: targetMonth,
          detail: effectiveDetail,
          knownDays,
          ...(!monthNeedsFullReval &&
          cachedCoversAllKnownMonthDays &&
          cachedFull?.monthRevision !== undefined &&
          effectiveDetail === 'control'
            ? { knownRevision: cachedFull.monthRevision }
            : {}),
          ...(!monthNeedsFullReval && cachedFull?.officialSnapshot?.version
            ? { knownOfficialVersion: cachedFull.officialSnapshot.version }
            : {}),
        },
        guard,
        {
          onResponse: raw => {
            if (raw?.policyVersion === 3 && raw.readIncomplete) {
              invalidateSameSessionIncompleteIfUncontested(targetMonth, startedAtSeq);
            }
          },
        }
      );
      if (reply?.policyVersion === 3 && reply.readIncomplete) {
        invalidateSameSessionIncompleteIfUncontested(targetMonth, startedAtSeq);
      }
      check();
    } catch (error) {
      // R8-08, R17-01, R22-05 & R24-06: Propagate `data-loss` BEFORE abort `check()` (within same
      // session scope) without displacing a newer concurrent Policy v2 official, AND record the
      // originating month so `useCudyrReport` never misattributes a protected month error to siblings!
      if (isDataLossError(error)) {
        markCudyrDataLossMonth(error, targetMonth);
        invalidateSameSessionDataLoss(targetMonth, startedAtSeq);
      }
      check();
      const { isTransportFailure, isLegacyCompatError } = classifyCudyrProjectionError(error);
      // R27-04 & R27-05: Integrity (`data-loss`) and explicit Functions error codes NEVER fall back
      // to legacy reconstruction via message regex; multi-month ranges with ANY authoritative v2/v3
      // month never fall back to unversioned legacy `readRecordRange` reconstruction either.
      const legacyFallbackAllowed =
        isLegacyCompatError && cachedFull?.policyVersion !== 3 && !rangeBlocksLegacyFallback();
      if (!legacyFallbackAllowed) {
        if (isTransportFailure) {
          throw new Error(
            cachedFull
              ? 'Lectura incompleta de Firebase. Se conserva la copia anterior.'
              : 'Lectura incompleta de Firebase.'
          );
        }
        throw error;
      }
      fallbackErrors.set(targetMonth, error);
      return null;
    }

    if (reply?.policyVersion === 2) {
      let saved;
      try {
        saved = await decodeOfficialCudyrReport(reply.official, cachedFull);
      } catch (error) {
        if (reply.official.state !== 'unchanged') throw error;
        const authoritative = await probeOfficialCudyrReport(targetMonth, guard);
        check();
        if (authoritative.state === 'missing')
          throw new Error('El informe cambió; vuelva a cargar el mes.');
        saved = await decodeOfficialCudyrReport(authoritative);
      }
      check();
      if (saved) {
        // R6-10, R8-10, R9-11 & R13-03: Guard delayed Policy v2 replies against concurrent v3, newer v2,
        // an evicted-v2 tombstone, OR a concurrent incomplete invalidation!
        const putResult = cache.put(saved, { startedAtSeq });
        if (putResult.accepted) onSeqAdvance?.(cache.currentSeq());
        if (
          !putResult.accepted &&
          (putResult.newerCached ||
            putResult.evictedV2 ||
            putResult.invalidatedIncomplete ||
            putResult.supersededByWatermark)
        ) {
          // R17-02: Apply the exact same `canPromoteCached` veto to delayed v2 replies so an
          // invalidated v3 revision is NEVER promoted or cleared of `cacheVerificationRequired`!
          if (
            !putResult.invalidatedIncomplete &&
            canPromoteCached(putResult.newerCached, targetMonth, sliceFrom, sliceTo)
          ) {
            onSeqAdvance?.(cache.currentSeq());
            return sliceCudyrReportDataset(putResult.newerCached, sliceFrom, sliceTo);
          }
          const retrySeq = cache.currentSeq();
          onSeqAdvance?.(retrySeq);
          const refreshed = await callProjectionGuarded({ month: targetMonth, detail }, retrySeq);
          if (refreshed.policyVersion === 2) {
            const refreshedSaved = await decodeOfficialCudyrReport(refreshed.official);
            check();
            if (refreshedSaved) {
              const retryPut = cache.put(refreshedSaved, { startedAtSeq: retrySeq });
              if (retryPut.accepted) onSeqAdvance?.(cache.currentSeq());
              if (
                retryPut.invalidatedIncomplete ||
                retryPut.supersededByWatermark ||
                retryPut.evictedV2 ||
                cache.incompleteInvalidatedSince(targetMonth, retrySeq)
              ) {
                return sliceCudyrReportDataset(
                  failClosedStaleReply(refreshedSaved, targetMonth),
                  sliceFrom,
                  sliceTo
                );
              }
              const chosen =
                !retryPut.accepted && retryPut.newerCached
                  ? canPromoteCached(retryPut.newerCached, targetMonth, sliceFrom, sliceTo)
                    ? (() => {
                        onSeqAdvance?.(cache.currentSeq());
                        return retryPut.newerCached;
                      })()
                    : failClosedStaleReply(retryPut.newerCached, targetMonth)
                  : refreshedSaved;
              return sliceCudyrReportDataset(chosen, sliceFrom, sliceTo);
            }
          } else if (refreshed.policyVersion === 3) {
            let merged = mergeCudyrMonthProjection(
              targetMonth,
              refreshed,
              !putResult.invalidatedIncomplete &&
                isSingleMonthFor(putResult.newerCached, targetMonth)
                ? putResult.newerCached
                : undefined
            );
            if (await hasProjectionContentMismatch(refreshed, merged)) {
              merged = markInconsistentProjection(merged);
            }
            check();
            if (cudyrReportReadIncomplete(merged)) {
              return handleIncompleteV3Reply(merged, retrySeq);
            }
            const retryPut = cache.put(merged, { startedAtSeq: retrySeq });
            if (retryPut.accepted) onSeqAdvance?.(cache.currentSeq());
            if (
              retryPut.invalidatedIncomplete ||
              retryPut.needsFullRevalidation ||
              retryPut.supersededByWatermark ||
              retryPut.evictedV2 ||
              cache.incompleteInvalidatedSince(targetMonth, retrySeq)
            ) {
              return sliceCudyrReportDataset(
                failClosedStaleReply(merged, targetMonth),
                sliceFrom,
                sliceTo
              );
            }
            return sliceCudyrReportDataset(merged, sliceFrom, sliceTo);
          }
          if (putResult.invalidatedIncomplete || putResult.supersededByWatermark) {
            return sliceCudyrReportDataset(
              failClosedStaleReply(saved, targetMonth),
              sliceFrom,
              sliceTo
            );
          }
          if (putResult.evictedV2) {
            return sliceCudyrReportDataset(
              {
                ...saved,
                readIncomplete: true,
                issues: [
                  ...new Set([
                    ...saved.issues,
                    'El cierre oficial anterior fue reemplazado; vuelva a consultar.',
                  ]),
                ],
              },
              sliceFrom,
              sliceTo
            );
          }
        }
        return sliceCudyrReportDataset(saved, sliceFrom, sliceTo);
      }
      return null;
    }

    if (reply?.policyVersion === 3) {
      // R6-09: Re-read latest cached entry AND check evidence invalidation generation so an
      // in-flight `control` `unchanged` reply can NEVER resurrect a failed `full` audit!
      const latestCachedForMerge = scope ? cache.getFullMonth(targetMonth) : undefined;
      const invalidatedInFlight = cache.evidenceInvalidatedSince(targetMonth, startedAtSeq);
      const mergeBase =
        latestCachedForMerge &&
        (!cachedFull ||
          (latestCachedForMerge.monthRevision ?? -1) >= (cachedFull.monthRevision ?? -1))
          ? latestCachedForMerge
          : cachedFull;
      const safeMergeBase =
        mergeBase && invalidatedInFlight
          ? {
              ...mergeBase,
              fullEvidenceLoaded: false,
              observations: [],
              captures: [],
              dischargeAudit: [],
              cacheVerificationRequired: true,
            }
          : mergeBase;
      let merged = mergeCudyrMonthProjection(targetMonth, reply, safeMergeBase);
      if (invalidatedInFlight && merged.fullEvidenceLoaded) {
        merged = {
          ...merged,
          fullEvidenceLoaded: false,
          observations: [],
          captures: [],
          dischargeAudit: [],
        };
      }
      let activeReply = reply;
      if (!merged.readIncomplete && (await hasProjectionContentMismatch(activeReply, merged))) {
        const authoritative = await callProjectionGuarded({ month: targetMonth, detail });
        if (authoritative?.policyVersion === 3) {
          activeReply = authoritative;
          merged = mergeCudyrMonthProjection(targetMonth, authoritative);
          if (await hasProjectionContentMismatch(activeReply, merged)) {
            merged = markInconsistentProjection(merged);
          }
        } else {
          merged = markInconsistentProjection(merged);
        }
      }
      check();
      if (cudyrReportReadIncomplete(merged)) {
        return handleIncompleteV3Reply(merged, startedAtSeq);
      } else {
        const putResult = cache.put(merged, { startedAtSeq });
        if (putResult.accepted) onSeqAdvance?.(cache.currentSeq());
        if (!putResult.accepted && putResult.needsFullRevalidation) {
          return sliceCudyrReportDataset(
            failClosedStaleReply(merged, targetMonth),
            sliceFrom,
            sliceTo
          );
        }
        if (
          !putResult.accepted &&
          (putResult.newerCached ||
            putResult.invalidatedIncomplete ||
            putResult.supersededByWatermark)
        ) {
          if (
            !putResult.invalidatedIncomplete &&
            canPromoteCached(putResult.newerCached, targetMonth, sliceFrom, sliceTo)
          ) {
            onSeqAdvance?.(cache.currentSeq());
            return sliceCudyrReportDataset(putResult.newerCached, sliceFrom, sliceTo);
          }
          const retrySeq = cache.currentSeq();
          onSeqAdvance?.(retrySeq);
          const refreshed = await callProjectionGuarded({ month: targetMonth, detail }, retrySeq);
          if (refreshed.policyVersion === 2) {
            const saved = await decodeOfficialCudyrReport(refreshed.official);
            check();
            if (saved) {
              const retryPut = cache.put(saved, { startedAtSeq: retrySeq });
              if (retryPut.accepted) onSeqAdvance?.(cache.currentSeq());
              if (
                retryPut.invalidatedIncomplete ||
                retryPut.supersededByWatermark ||
                retryPut.evictedV2 ||
                cache.incompleteInvalidatedSince(targetMonth, retrySeq)
              ) {
                return sliceCudyrReportDataset(
                  failClosedStaleReply(saved, targetMonth),
                  sliceFrom,
                  sliceTo
                );
              }
              return sliceCudyrReportDataset(saved, sliceFrom, sliceTo);
            }
          } else if (refreshed.policyVersion === 3) {
            merged = mergeCudyrMonthProjection(
              targetMonth,
              refreshed,
              !putResult.invalidatedIncomplete &&
                isSingleMonthFor(putResult.newerCached, targetMonth)
                ? putResult.newerCached
                : undefined
            );
            if (await hasProjectionContentMismatch(refreshed, merged)) {
              merged = markInconsistentProjection(merged);
            }
            check();
            if (cudyrReportReadIncomplete(merged)) {
              return handleIncompleteV3Reply(merged, retrySeq);
            } else {
              const retryPut = cache.put(merged, { startedAtSeq: retrySeq });
              if (retryPut.accepted) onSeqAdvance?.(cache.currentSeq());
              if (
                retryPut.invalidatedIncomplete ||
                retryPut.needsFullRevalidation ||
                retryPut.supersededByWatermark ||
                retryPut.evictedV2 ||
                cache.incompleteInvalidatedSince(targetMonth, retrySeq)
              ) {
                return sliceCudyrReportDataset(
                  failClosedStaleReply(merged, targetMonth),
                  sliceFrom,
                  sliceTo
                );
              }
              if (!retryPut.accepted && retryPut.newerCached) {
                const chosen = canPromoteCached(
                  retryPut.newerCached,
                  targetMonth,
                  sliceFrom,
                  sliceTo
                )
                  ? (() => {
                      onSeqAdvance?.(cache.currentSeq());
                      return retryPut.newerCached;
                    })()
                  : failClosedStaleReply(retryPut.newerCached, targetMonth);
                return sliceCudyrReportDataset(chosen, sliceFrom, sliceTo);
              }
            }
          } else if (putResult.invalidatedIncomplete || putResult.supersededByWatermark) {
            return sliceCudyrReportDataset(
              failClosedStaleReply(merged, targetMonth),
              sliceFrom,
              sliceTo
            );
          }
        }
      }
      return sliceCudyrReportDataset(merged, sliceFrom, sliceTo);
    }

    return null;
  };

  const monthSliceBounds = rangeMonths.map(targetMonth => {
    const mFirst = `${targetMonth}-01`;
    const mLast = new Date(
      Date.UTC(Number(targetMonth.slice(0, 4)), Number(targetMonth.slice(5)), 0)
    )
      .toISOString()
      .slice(0, 10);
    return {
      targetMonth,
      sliceFrom: from > mFirst ? from : mFirst,
      sliceTo: to < mLast ? to : mLast,
    };
  });

  const partStartedAtSeq = rangeMonths.map(() => cache.currentSeq());
  const fallbackErrors = new Map<string, unknown>();

  const parts = await Promise.all(
    monthSliceBounds.map(({ targetMonth, sliceFrom, sliceTo }, idx) => {
      partStartedAtSeq[idx] = cache.currentSeq();
      return loadOneMonthPersisted(targetMonth, sliceFrom, sliceTo, seq => {
        if (seq > (partStartedAtSeq[idx] ?? 0)) partStartedAtSeq[idx] = seq;
      });
    })
  );
  check();

  if (!parts.every((part): part is NonNullable<typeof part> => part !== null)) {
    // R26-05 & R27-04: Revalidate range authority AFTER `Promise.all` settles so a cold-cache race
    // where October fails with `invalid-argument` while September resolves v3 OR v2 official NEVER
    // runs unversioned legacy multi-month reconstruction!
    const hasResolvedV3 = parts.some(part => part?.policyVersion === 3);
    const hasResolvedAuthoritativeMulti =
      rangeMonths.length > 1 &&
      parts.some(
        part =>
          part?.policyVersion === 3 || part?.policyVersion === 2 || Boolean(part?.officialSnapshot)
      );
    if (hasResolvedV3 || hasResolvedAuthoritativeMulti || rangeBlocksLegacyFallback()) {
      const originalError = rangeMonths
        .map(m => fallbackErrors.get(m))
        .find(err => err !== undefined);
      if (originalError !== undefined) throw originalError;
      throw new Error('Lectura incompleta de Firebase.');
    }
    return null;
  }

  const degradeDisplacedPart = (
    part: CudyrReportDataset,
    targetMonth: string
  ): CudyrReportDataset =>
    stripDatasetEvidenceAndApprovals(
      part,
      targetMonth,
      'El reporte cambió durante la consulta; vuelva a consultar.'
    );

  const applyPostFetchAuditInvalidation = (
    part: CudyrReportDataset,
    targetMonth: string,
    startedAt: number
  ): CudyrReportDataset => {
    if (
      !cudyrReportReadIncomplete(part) &&
      (cache.incompleteInvalidatedSince(targetMonth, startedAt) ||
        cache.evidenceInvalidatedSince(targetMonth, startedAt) ||
        cache.explicitlyEvictedSince(targetMonth, startedAt))
    ) {
      const issue = cache.evidenceInvalidatedSince(targetMonth, startedAt)
        ? 'Evidencia de auditoría incompleta; vuelva a consultar.'
        : 'El estado del mes cambió durante la consulta; vuelva a consultar.';
      return stripDatasetEvidenceAndApprovals(part, targetMonth, issue);
    }
    return part;
  };

  const revalidatePartsToFixedPoint = async (
    initialParts: CudyrReportDataset[]
  ): Promise<CudyrReportDataset[]> => {
    if (!scope) return initialParts;
    let currentParts = initialParts;
    for (let pass = 0; pass < 3; pass += 1) {
      let didAsyncRefresh = false;
      currentParts = await Promise.all(
        currentParts.map(async (part, idx) => {
          const boundsInfo = monthSliceBounds[idx]!;
          const latestCached = cache.getFullMonth(boundsInfo.targetMonth);
          if (
            !cudyrReportReadIncomplete(part) &&
            (cache.incompleteInvalidatedSince(boundsInfo.targetMonth, partStartedAtSeq[idx]!) ||
              cache.evidenceInvalidatedSince(boundsInfo.targetMonth, partStartedAtSeq[idx]!))
          ) {
            didAsyncRefresh = true;
            partStartedAtSeq[idx] = cache.currentSeq();
            const refreshed = await loadOneMonthPersisted(
              boundsInfo.targetMonth,
              boundsInfo.sliceFrom,
              boundsInfo.sliceTo
            );
            check();
            if (refreshed) return refreshed;
            return sliceCudyrReportDataset(
              applyPostFetchAuditInvalidation(part, boundsInfo.targetMonth, 0),
              boundsInfo.sliceFrom,
              boundsInfo.sliceTo
            );
          }
          if (
            part.policyVersion === 2 &&
            cache.v2EvictedSince(boundsInfo.targetMonth, partStartedAtSeq[idx]!)
          ) {
            didAsyncRefresh = true;
            partStartedAtSeq[idx] = cache.currentSeq();
            const refreshed = await loadOneMonthPersisted(
              boundsInfo.targetMonth,
              boundsInfo.sliceFrom,
              boundsInfo.sliceTo
            );
            check();
            return (
              refreshed ||
              sliceCudyrReportDataset(
                {
                  ...part,
                  readIncomplete: true,
                  issues: [
                    ...new Set([
                      ...part.issues,
                      'El cierre oficial anterior fue reemplazado; vuelva a consultar.',
                    ]),
                  ],
                },
                boundsInfo.sliceFrom,
                boundsInfo.sliceTo
              )
            );
          }
          const supersededInCache =
            cache.hasSupersedingEntryForMonth(
              boundsInfo.targetMonth,
              part,
              partStartedAtSeq[idx]!
            ) || cache.supersededSince(boundsInfo.targetMonth, partStartedAtSeq[idx]!);
          if (supersededInCache) {
            if (
              latestCached &&
              canPromoteCached(
                latestCached,
                boundsInfo.targetMonth,
                boundsInfo.sliceFrom,
                boundsInfo.sliceTo
              )
            ) {
              partStartedAtSeq[idx] = cache.currentSeq();
              return sliceCudyrReportDataset(
                latestCached,
                boundsInfo.sliceFrom,
                boundsInfo.sliceTo
              );
            }
            // R16-03, R17-03 & R30-02: Never promote or silently retain a part after explicit eviction
            // or full-revalidation lock; degrade cleanly to fail closed!
            if (
              cudyrReportReadIncomplete(part) ||
              cache.needsFullRevalidation(boundsInfo.targetMonth) ||
              cache.explicitlyEvictedSince(boundsInfo.targetMonth, partStartedAtSeq[idx]!)
            ) {
              return sliceCudyrReportDataset(
                cudyrReportReadIncomplete(part)
                  ? part
                  : degradeDisplacedPart(part, boundsInfo.targetMonth),
                boundsInfo.sliceFrom,
                boundsInfo.sliceTo
              );
            }
            didAsyncRefresh = true;
            partStartedAtSeq[idx] = cache.currentSeq();
            const refreshed = await loadOneMonthPersisted(
              boundsInfo.targetMonth,
              boundsInfo.sliceFrom,
              boundsInfo.sliceTo,
              seq => {
                if (seq > (partStartedAtSeq[idx] ?? 0)) partStartedAtSeq[idx] = seq;
              }
            );
            check();
            return (
              refreshed ||
              sliceCudyrReportDataset(
                degradeDisplacedPart(latestCached || part, boundsInfo.targetMonth),
                boundsInfo.sliceFrom,
                boundsInfo.sliceTo
              )
            );
          }
          return applyPostFetchAuditInvalidation(
            part,
            boundsInfo.targetMonth,
            partStartedAtSeq[idx]!
          );
        })
      );
      check();
      if (!didAsyncRefresh) break;
    }
    // R6-12, R7-09, R16-03, R17-03 & R22-01: Final convergence + audit/superseded invalidation check!
    return currentParts.map((part, idx) => {
      const boundsInfo = monthSliceBounds[idx]!;
      const latestCached = cache.getFullMonth(boundsInfo.targetMonth);
      const supersededInCache =
        cache.hasSupersedingEntryForMonth(boundsInfo.targetMonth, part, partStartedAtSeq[idx]!) ||
        cache.supersededSince(boundsInfo.targetMonth, partStartedAtSeq[idx]!);
      if (!supersededInCache) {
        return applyPostFetchAuditInvalidation(
          part,
          boundsInfo.targetMonth,
          partStartedAtSeq[idx]!
        );
      }
      if (
        latestCached &&
        canPromoteCached(
          latestCached,
          boundsInfo.targetMonth,
          boundsInfo.sliceFrom,
          boundsInfo.sliceTo
        )
      ) {
        return sliceCudyrReportDataset(latestCached, boundsInfo.sliceFrom, boundsInfo.sliceTo);
      }
      return sliceCudyrReportDataset(
        cudyrReportReadIncomplete(part) ? part : degradeDisplacedPart(part, boundsInfo.targetMonth),
        boundsInfo.sliceFrom,
        boundsInfo.sliceTo
      );
    });
  };

  const combineParts = (resolvedParts: CudyrReportDataset[]): CudyrReportDataset =>
    combineCudyrMonthParts(resolvedParts, rangeMonths, from, to, cudyrReportReadIncomplete);

  let freshParts = await revalidatePartsToFixedPoint(parts);
  check();
  let combined = combineParts(freshParts);
  // R7-14: When EVERY month in a single- or multi-month range is official, local pending items
  // cannot modify any day in the range — return directly without failing on local queue reads!
  if (isFullyOfficialCudyrRange(combined, rangeMonths)) return combined;

  let pending: Awaited<ReturnType<typeof readPending>> = [];
  let pendingFailed = false;
  try {
    pending = await readPending();
    check();
  } catch (pendingError) {
    check();
    pendingFailed = true;
    cudyrReportLoaderLogger.warn(
      'CUDYR: no se pudo leer la cola local de pendientes.',
      pendingError instanceof Error ? pendingError.name : 'error'
    );
  }

  freshParts = await revalidatePartsToFixedPoint(freshParts);
  check();
  combined = combineParts(freshParts);
  if (isFullyOfficialCudyrRange(combined, rangeMonths)) return combined;
  if (pendingFailed) return markLocalPendingReadIncomplete(combined);
  return applyLocalPendingCudyrOverlay(combined, pending);
};
