import type { CudyrDailyExclusion, SaveCudyrExclusionRequest } from '@/types/domain/cudyrExclusion';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  callCudyrFunction,
  readAllCudyrPages,
  type CudyrFunctionEndpoint,
} from '@/services/cudyr/cudyrFunctionsCall';

/** Each call is its own operation, begun when the person acts: the guard is taken here. */
const call = <T>(endpoint: CudyrFunctionEndpoint, request: unknown, signal?: AbortSignal) =>
  callCudyrFunction<T>(
    endpoint,
    request,
    guardAuthoringSession({ signal, message: 'La sesión cambió. Vuelva a consultar.' })
  );
export const saveCudyrExclusion = (request: SaveCudyrExclusionRequest, signal: AbortSignal) =>
  call<{ persisted: boolean; exclusion: CudyrDailyExclusion }>(
    'archiveCudyrHistory',
    request,
    signal
  );
export const readCudyrExclusions = (month: string, signal?: AbortSignal) =>
  readAllCudyrPages<
    CudyrDailyExclusion,
    { exclusions: CudyrDailyExclusion[]; nextCursor: string | null }
  >(
    cursor =>
      call(
        'readCudyrHistory',
        { kind: 'daily-exclusions', month, ...(cursor ? { cursor } : {}) },
        signal
      ),
    page => page.exclusions,
    'Lectura de exclusiones incompleta.'
  );
