import {
  applyLocalPendingCudyrOverlay,
  combineCudyrMonthParts,
  markLocalPendingReadIncomplete,
  mergeCudyrMonthProjection,
  readCudyrMonthProjection,
  sliceCudyrReportDataset,
} from '@/services/cudyr/cudyrMonthProjectionService';
import { decodeOfficialCudyrReport } from '@/features/cudyr/services/cudyrOfficialReport';
import {
  cudyrReportCache,
  cudyrReportReadIncomplete,
} from '@/features/cudyr/services/cudyrReportCache';
import type { readPendingCudyrEpisodes } from '@/features/cudyr/services/cudyrPendingRead';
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
  scope: string;
  cacheOwner: object;
  guard: AuthoringSessionGuard;
  readPending: typeof readPendingCudyrEpisodes;
}

const errorCodeOf = (error: unknown): string =>
  error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : '';

const isLegacyCompatError = (error: unknown): boolean => {
  const code = errorCodeOf(error);
  const message = error instanceof Error ? error.message : '';
  return (
    code === 'functions/unimplemented' ||
    code === 'unimplemented' ||
    code === 'functions/not-found' ||
    code === 'not-found' ||
    code === 'functions/invalid-argument' ||
    code === 'invalid-argument' ||
    code === 'app/no-app' ||
    (!code && /app\/no-app|auth.*no.*iniciado|Firebase App|not initialized/i.test(message))
  );
};

const isTransportFailure = (error: unknown): boolean => {
  const code = errorCodeOf(error);
  return (
    code === 'functions/unavailable' ||
    code === 'unavailable' ||
    code === 'functions/deadline-exceeded' ||
    code === 'deadline-exceeded' ||
    code === 'functions/internal' ||
    code === 'internal'
  );
};

const buildKnownDays = (
  report: CudyrReportDataset | undefined
): Record<string, number> | undefined => {
  if (!report || report.policyVersion !== 3 || !report.dayStatuses || !report.coverage.length) {
    return undefined;
  }
  const knownDays: Record<string, number> = {};
  for (const day of report.coverage) {
    const rev = report.dayStatuses[day.date]?.revision;
    if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1) return undefined;
    knownDays[day.date] = rev;
  }
  return knownDays;
};

const markSuperseded = (report: CudyrReportDataset): CudyrReportDataset => ({
  ...report,
  officialSnapshot: undefined,
  readIncomplete: true,
  issues: [
    ...new Set([
      ...report.issues,
      'El estado del mes cambió durante la consulta; vuelva a consultar.',
    ]),
  ],
});

const isDataLossError = (error: unknown): boolean => {
  const code = errorCodeOf(error);
  return code === 'functions/data-loss' || code === 'data-loss';
};

/**
 * Single-call Policy v3 daily-persisted projection loader (with Policy v2 official archive support).
 * Fails closed on `readIncomplete` / `data-loss` by invalidating the month in cache; falls back
 * to the legacy Firestore loader only when the callable endpoint itself is not deployed.
 */
export const loadPersistedCudyrRange = async ({
  from,
  to,
  rangeMonths,
  scope,
  cacheOwner,
  guard,
  readPending,
}: LoadPersistedCudyrRangeParams): Promise<CudyrReportDataset | null> => {
  const { check } = guard;
  const cache = cudyrReportCache(cacheOwner, scope, Boolean(scope));

  const invalidateOnIncomplete = (month: string, raw: unknown) => {
    if (!scope || authoringSessionScope() !== scope) return;
    if (
      raw &&
      typeof raw === 'object' &&
      (raw as { policyVersion?: unknown }).policyVersion === 3 &&
      (raw as { readIncomplete?: unknown }).readIncomplete === true
    ) {
      cache.invalidateMonth(month);
    }
  };

  const loadOneMonth = async (month: string): Promise<CudyrReportDataset | null> => {
    const startedEpoch = scope ? cache.epochFor(month) : undefined;
    const needsFullAudit = Boolean(scope) && cache.needsFullAudit(month);
    const detail = needsFullAudit ? 'full' : 'control';
    const cachedFull = scope && !needsFullAudit ? cache.getFullMonth(month) : undefined;
    const reusable = cachedFull && !cachedFull.cacheVerificationRequired ? cachedFull : undefined;
    const knownDays = buildKnownDays(reusable);

    let reply;
    try {
      reply = await readCudyrMonthProjection(
        {
          month,
          detail,
          ...(reusable?.policyVersion === 3 && typeof reusable.monthRevision === 'number'
            ? { knownRevision: reusable.monthRevision }
            : {}),
          ...(knownDays ? { knownDays } : {}),
          ...(reusable?.officialSnapshot?.version
            ? { knownOfficialVersion: reusable.officialSnapshot.version }
            : {}),
        },
        guard,
        { onResponse: raw => invalidateOnIncomplete(month, raw) }
      );
    } catch (error) {
      if (isDataLossError(error) && scope && authoringSessionScope() === scope) {
        cache.requireFullAudit(month);
      }
      check();
      if (isLegacyCompatError(error)) return null;
      if (isTransportFailure(error)) {
        throw new Error('Lectura incompleta de Firebase.');
      }
      throw error;
    }
    check();

    if (reply.policyVersion === 2) {
      let decoded: CudyrReportDataset | undefined;
      if (reply.official.state === 'unchanged' && reusable?.officialSnapshot?.packed) {
        try {
          decoded = await decodeOfficialCudyrReport(reply.official, reusable);
        } catch {
          // Local cached gzip copy could not be verified: fetch authoritative full payload.
        }
      }
      if (!decoded) {
        const authoritative =
          reply.official.state === 'ready'
            ? reply
            : await readCudyrMonthProjection({ month, detail }, guard);
        check();
        if (authoritative.policyVersion !== 2 || authoritative.official.state !== 'ready') {
          cache.invalidateMonth(month);
          throw new Error('El informe oficial cambió durante la consulta; vuelva a cargar el mes.');
        }
        decoded = await decodeOfficialCudyrReport(authoritative.official);
      }
      check();
      if (scope && !cache.put(decoded, startedEpoch, { audited: needsFullAudit })) {
        return markSuperseded(decoded);
      }
      return decoded;
    }

    // Policy v3 (`ready`, `unchanged`, or `partial`).
    let merged: CudyrReportDataset;
    if (reply.state === 'unchanged' && !reusable) {
      const fresh = await readCudyrMonthProjection({ month, detail }, guard, {
        onResponse: raw => invalidateOnIncomplete(month, raw),
      });
      check();
      if (fresh.policyVersion !== 3) {
        cache.invalidateMonth(month);
        throw new Error('El estado del mes cambió durante la consulta; vuelva a cargar el mes.');
      }
      merged = mergeCudyrMonthProjection(fresh);
    } else {
      merged = mergeCudyrMonthProjection(reply, reusable);
    }

    if (cudyrReportReadIncomplete(merged)) {
      cache.invalidateMonth(month);
    } else if (scope && !cache.put(merged, startedEpoch, { audited: needsFullAudit })) {
      return markSuperseded(merged);
    }
    return merged;
  };

  const parts: CudyrReportDataset[] = [];
  for (const month of rangeMonths) {
    const part = await loadOneMonth(month);
    if (!part) return null;
    parts.push(part);
  }
  const combined =
    parts.length === 1
      ? sliceCudyrReportDataset(parts[0]!, from, to)
      : combineCudyrMonthParts(parts, from, to);

  if (combined.officialSnapshot) return combined;

  try {
    const pending = await readPending();
    check();
    return applyLocalPendingCudyrOverlay(combined, pending);
  } catch (pendingError) {
    check();
    cudyrReportLoaderLogger.warn(
      'CUDYR: no se pudo leer la cola local de pendientes.',
      pendingError instanceof Error ? pendingError.name : 'error'
    );
    return markLocalPendingReadIncomplete(combined);
  }
};
