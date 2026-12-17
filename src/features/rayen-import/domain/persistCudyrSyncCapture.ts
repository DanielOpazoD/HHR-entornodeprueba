import type { CudyrSourcePlacement } from '@/types/domain/cudyrPlacement';
import type { ClinicalCudyrSource } from './clinicalCudyrPreflight';
import { MaternalRunMismatchError } from '../contracts/clinicalReadError';
import type { ClinicalFillError } from '../contracts/clinicalFillContracts';
import type { ArchiveCudyrHistoryRequest } from '@/types/domain/cudyrHistory';
import {
  buildClinicalFillError,
  classifyRayenSyncIssueReason,
} from '../observability/rayenSyncDiagnostics';
import { buildCudyrCaptureParts } from './cudyrCapturePlan';
import { createConcurrencyGate } from './concurrencyGate';
import type { ClinicalFillStageTimer } from './clinicalFillPerformance';

export const CUDYR_ARCHIVE_CONCURRENCY = 6;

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
