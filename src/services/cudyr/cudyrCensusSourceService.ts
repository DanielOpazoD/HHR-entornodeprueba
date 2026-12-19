import { supplementMonths } from './cudyrSupplementService';
import { callCudyrFunction, readAllCudyrPages } from './cudyrFunctionsCall';
import { readInCudyrWorker } from './cudyrWorkerRead';
import type { CudyrCensusSource, ArchivedCudyrCensus } from '@/types/domain/cudyrHistory';
import {
  guardAuthoringSession,
  type AuthoringSessionGuard,
} from '@/services/session/authoringSession';
export const loadCudyrCensusSources = async (from: string, to: string, signal: AbortSignal) => {
  const guard = guardAuthoringSession({ signal });
  const result: ArchivedCudyrCensus[] = [];
  for (const month of supplementMonths(from, to)) {
    const monthReports = await readAllCudyrPages<
      ArchivedCudyrCensus,
      { reports: ArchivedCudyrCensus[]; nextCursor: string | null }
    >(
      cursor =>
        callCudyrFunction(
          'readCudyrHistory',
          { kind: 'daily-census-sources', month, ...(cursor ? { cursor } : {}) },
          guard
        ),
      page => page.reports,
      'Paginación censal incompleta.'
    );
    result.push(...monthReports);
  }
  return result;
};
export const saveCudyrCensusSource = (
  source: CudyrCensusSource,
  base64: string,
  observedAt: string,
  guard: AuthoringSessionGuard
) =>
  callCudyrFunction<{ persisted: boolean }>(
    'archiveCudyrHistory',
    { kind: 'import-daily-census-source', confirmed: true, source, base64, observedAt },
    guard
  );
export const readCudyrCensusFile = async (
  base64: string,
  signal: AbortSignal
): Promise<CudyrCensusSource> => {
  const buffer = Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer;
  return readInCudyrWorker(
    { buffer, kind: 'census' },
    signal,
    'No se pudo leer el censo.',
    (data: { kind?: string; report?: CudyrCensusSource; error?: string }) => {
      if (data.kind === 'census' && data.report) return data.report;
      throw new Error(data.error || 'Censo no reconocido.');
    }
  );
};
