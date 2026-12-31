import type { CudyrSourcePlacement } from '@/types/domain/cudyrPlacement';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ClinicalCudyrSource } from './clinicalCudyrPreflight';
import { MaternalRunMismatchError } from '../contracts/clinicalReadError';
import type { ClinicalFillError } from '../contracts/clinicalFillContracts';
import type {
  ArchiveCudyrHistoryRequest,
  CudyrArchiveLocalContext,
} from '@/types/domain/cudyrHistory';
import { previousCensusIsoDay } from '@/domain/evaluationScales/importedCudyr';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import {
  buildClinicalFillError,
  classifyRayenSyncIssueReason,
} from '../observability/rayenSyncDiagnostics';
import { buildCudyrCaptureParts } from './cudyrCapturePlan';
import { createConcurrencyGate } from './concurrencyGate';
import type { ClinicalFillStageTimer } from './clinicalFillPerformance';

export const CUDYR_ARCHIVE_CONCURRENCY = 6;
const MAX_LOCAL_MOVEMENT_SPAN_DAYS = 366;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * R13-02 & R14-02: Mirrors server `cudyrHistoryContext.js` + `cudyrHistoryFunctions.js` movement
 * extraction (including compatible `originalData` fallback and skipping `deletedAt` movements) so
 * offline queued captures retain any retroactive discharge/transfer/CMA range from `record`.
 */
export const collectEpisodeMovementAffectedRange = (
  record: DailyRecord,
  clinicalEpisodeId: string,
  authorityDate: string
): { from: string; to: string } | null => {
  if (!clinicalEpisodeId || !ISO_DAY_RE.test(authorityDate)) return null;
  const movements = [
    ...(record.discharges || []),
    ...(record.transfers || []),
    ...(record.cma || []),
  ];
  let earliest = '';
  for (const item of movements) {
    const candidate = item as {
      deletedAt?: string;
      clinicalEpisodeId?: string;
      movementDate?: string;
      admissionDate?: string;
      originalData?: { clinicalEpisodeId?: string; admissionDate?: string };
    };
    if (candidate?.deletedAt) continue;
    const id = candidate?.clinicalEpisodeId || candidate?.originalData?.clinicalEpisodeId;
    if (id !== clinicalEpisodeId) continue;
    const original =
      candidate.originalData?.clinicalEpisodeId && candidate.originalData.clinicalEpisodeId !== id
        ? undefined
        : candidate.originalData;
    const admissionDate = candidate.admissionDate ?? original?.admissionDate;
    const dates: string[] = [];
    if (typeof candidate.movementDate === 'string' && ISO_DAY_RE.test(candidate.movementDate)) {
      dates.push(candidate.movementDate, previousCensusIsoDay(candidate.movementDate));
    }
    if (typeof admissionDate === 'string' && ISO_DAY_RE.test(admissionDate)) {
      dates.push(admissionDate);
    }
    for (const d of dates) {
      if (d <= authorityDate && (!earliest || d < earliest)) earliest = d;
    }
  }
  if (!earliest) return null;
  const floor = addCalendarDays(authorityDate, -MAX_LOCAL_MOVEMENT_SPAN_DAYS);
  return { from: earliest < floor ? floor : earliest, to: authorityDate };
};

/**
 * R14-02: Returns `contextCaptured: true` ONLY when the episode is definitively observed in
 * `record` (`beds`, `clinicalCrib`, or active `discharges`/`transfers`/`cma`). Otherwise returns
 * `undefined` so `readPendingCudyrEpisodes` keeps conservative `contextUnknownBefore` blocking.
 */
export const collectEpisodeArchiveLocalContext = (
  record: DailyRecord,
  clinicalEpisodeId: string,
  authorityDate: string
): CudyrArchiveLocalContext | undefined => {
  if (!clinicalEpisodeId || !ISO_DAY_RE.test(authorityDate)) return undefined;
  let foundInRecord = false;
  for (const patient of Object.values(record.beds || {})) {
    if (
      patient?.clinicalEpisodeId === clinicalEpisodeId ||
      patient?.clinicalCrib?.clinicalEpisodeId === clinicalEpisodeId
    ) {
      foundInRecord = true;
      break;
    }
  }
  if (!foundInRecord) {
    const movements = [
      ...(record.discharges || []),
      ...(record.transfers || []),
      ...(record.cma || []),
    ];
    for (const item of movements) {
      const candidate = item as {
        deletedAt?: string;
        clinicalEpisodeId?: string;
        originalData?: { clinicalEpisodeId?: string };
      };
      if (candidate?.deletedAt) continue;
      const id = candidate?.clinicalEpisodeId || candidate?.originalData?.clinicalEpisodeId;
      if (id === clinicalEpisodeId) {
        foundInRecord = true;
        break;
      }
    }
  }
  if (!foundInRecord) return undefined;
  return {
    contextCaptured: true,
    contextAffectedRange: collectEpisodeMovementAffectedRange(
      record,
      clinicalEpisodeId,
      authorityDate
    ),
  };
};

export type CudyrCaptureWriter = (
  request: ArchiveCudyrHistoryRequest
) => Promise<'persisted' | 'queued' | 'failed'>;

export const persistCudyrSyncCapture = async (input: {
  censusDate: string;
  runId: string;
  captureId: string;
  observedAt: string;
  episodes: string[];
  source: ClinicalCudyrSource;
  write: CudyrCaptureWriter;
  signal?: AbortSignal;
  recoverPlacements?: (episode: string) => Promise<CudyrSourcePlacement[]>;
  onPlacementsArchived?: (episode: string) => void;
  measure?: ClinicalFillStageTimer;
}): Promise<ClinicalFillError[]> => {
  // Keep history reads grouped even when individual receipts finish at different times.
  const read = createConcurrencyGate(CUDYR_ARCHIVE_CONCURRENCY, input.signal);
  const write = createConcurrencyGate(CUDYR_ARCHIVE_CONCURRENCY, input.signal);
  const measure: ClinicalFillStageTimer = input.measure ?? ((_stage, operation) => operation());
  const { recoverPlacements } = input;
  const errors = await Promise.all(
    input.episodes.map(async clinicalEpisodeId => {
      const issues: ClinicalFillError[] = [];
      const archiveFailure = (error: string) => [
        ...issues,
        buildClinicalFillError({
          bedId: '*',
          clinicalEpisodeId,
          source: 'cudyr',
          reason: 'historical_archive_failed',
          error,
        }),
      ];
      try {
        let recoveredPlacements: CudyrSourcePlacement[] | undefined;
        if (recoverPlacements) {
          try {
            recoveredPlacements = await read(() =>
              measure('cudyrArchivePlacementReads', () => recoverPlacements(clinicalEpisodeId))
            );
          } catch (error) {
            if (input.signal?.aborted) return [];
            issues.push(
              buildClinicalFillError({
                bedId: '*',
                clinicalEpisodeId,
                source: 'bed_history',
                reason: classifyRayenSyncIssueReason('bed_history', error),
                ...(error instanceof MaternalRunMismatchError
                  ? { cause: 'maternal_run_mismatch' }
                  : {}),
                error:
                  'No se pudo recuperar el historial de movimientos de camas. El guardado del CUDYR se verifica por separado. Reintente la sincronización.',
              })
            );
          }
        }
        // Build one episode’s parts only when its write slot opens. Keep them in order.
        return await write(async () => {
          const parts = buildCudyrCaptureParts({
            ...input,
            authorityDate: input.censusDate,
            clinicalEpisodeId,
            recoveredPlacements,
          });
          let pending = '';
          for (const part of parts) {
            input.signal?.throwIfAborted();
            const result = await measure('cudyrArchiveWrites', () => input.write(part));
            if (result === 'failed') {
              pending =
                'No se pudo conservar la captura CUDYR; requiere reintentar la sincronización.';
            } else if (result !== 'persisted') {
              pending ||=
                'La captura CUDYR está guardada localmente y pendiente de confirmación del servidor.';
            }
          }
          if (pending) return archiveFailure(pending);
          if (parts.length && recoveredPlacements?.length)
            input.onPlacementsArchived?.(clinicalEpisodeId);
          return issues;
        });
      } catch {
        // The coordinator owns cancellation; skipped work is not an archive failure.
        return input.signal?.aborted
          ? []
          : archiveFailure('No se pudo confirmar el archivo permanente CUDYR de este episodio.');
      }
    })
  );
  return errors.flat();
};
