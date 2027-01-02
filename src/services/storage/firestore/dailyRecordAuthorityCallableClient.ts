import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { SyncTaskContract } from '@/services/storage/syncQueueTypes';
import type { IntentionalBedClearRequest } from '@/types/domain/intentionalBedClear';
import type { SpecialtyManualIntent } from '@/types/domain/specialtyDecision';
import {
  ConcurrencyError,
  createFieldChangedElsewhereError,
} from '@/services/storage/syncErrorCatalog';

const NON_RETRYABLE_AUTHORITY_CODES = new Set([
  'aborted',
  'already-exists',
  'failed-precondition',
  'invalid-argument',
  'not-found',
  'permission-denied',
  'unauthenticated',
]);

const authorityErrorCode = (error: unknown): string =>
  String((error as { code?: unknown })?.code ?? '')
    .toLowerCase()
    .replace(/^functions\//, '');

const authorityErrorMessage = (error: unknown): string =>
  String((error as { message?: unknown })?.message ?? '');

export const normalizeDailyRecordAuthorityError = (error: unknown): unknown => {
  const code = authorityErrorCode(error);
  const message = authorityErrorMessage(error);
  if (/field_changed_elsewhere|movement_lineage_conflict/i.test(message)) {
    return createFieldChangedElsewhereError();
  }
  if (code === 'failed-precondition' && /requires an existing record/i.test(message)) {
    return Object.assign(new Error('El censo aún no existe en el servidor.'), {
      code: 'not-found',
    });
  }
  const versionConflict =
    /revision_mismatch|version_mismatch|base revision|remote revision/i.test(message) ||
    message === 'Daily record changed remotely before the authorized write transaction.';
  if (code === 'aborted' || versionConflict) {
    return new ConcurrencyError(
      'HHR detectó una versión más reciente de este censo y evitó sobrescribirla.',
      versionConflict ? 'version_mismatch' : 'semantic_conflict'
    );
  }
  return error;
};

export const shouldRetryDailyRecordAuthorityError = (error: unknown): boolean => {
  if (error instanceof ConcurrencyError) return false;
  return !NON_RETRYABLE_AUTHORITY_CODES.has(authorityErrorCode(error));
};

export interface DailyRecordAuthorityCallablePayload {
  date: string;
  record: DailyRecord;
  expectedLastUpdated?: string;
  mode: 'enforced';
  origin?: string;
  syncContract?: SyncTaskContract;
  responseMode?: 'full' | 'compact';
  dryRun?: boolean;
}

export interface DailyRecordAuthorityRecordDelta {
  baseRevision: number;
  baseLastUpdated: string;
  values: Record<string, unknown>;
}

export interface DailyRecordAuthorityCallableResponse {
  success: boolean;
  date: string;
  mode: 'enforced';
  authorityStatus: 'ok' | 'blocked';
  revision?: number;
  mutationId?: string;
  recordState?: {
    lastUpdated: string;
    meta: Record<string, unknown>;
    record?: DailyRecord;
    delta?: DailyRecordAuthorityRecordDelta;
    acceptedAsSent?: boolean;
  };
  coverage?: {
    activePatients: number;
    canonicalEpisodeIds: number;
    fallbackEpisodeKeys: number;
    degenerateFallbackEpisodeKeys: number;
  };
  violations: Array<{
    type: string;
    path: string;
    bedId?: string;
    episodeKey?: string;
    message?: string;
  }>;
}

export interface DailyRecordAuthorityPatchCallablePayload {
  date: string;
  patch: Record<string, unknown>;
  expectedLastUpdated?: string;
  mode: 'enforced';
  origin?: string;
  syncContract?: SyncTaskContract;
  baseValues?: Record<string, unknown>;
  exactCas?: boolean;
  historyPolicy?: 'snapshot' | 'skip';
  responseMode?: 'full' | 'delta';
  intentionalBedClear?: IntentionalBedClearRequest;
  specialtyIntent?: SpecialtyManualIntent;
  dryRun?: boolean;
}

/**
 * Techo explícito por llamada. El default del SDK (70 s) alargaba los cuelgues:
 * un patch caliente tarda 1,4–2,5 s y un guardado completo frío < 20 s, así que
 * 45 s ya es patológico y conviene fallar para que la recuperación actúe.
 */
export const DAILY_RECORD_AUTHORITY_CALLABLE_TIMEOUT_MS = 45_000;

export const AUTHORITY_READBACK_TIMEOUT_MS = 5_000;

const invokeAuthority = async (
  operation: 'save' | 'patch',
  payload: DailyRecordAuthorityCallablePayload | DailyRecordAuthorityPatchCallablePayload,
  assertCanPublish?: () => void
): Promise<DailyRecordAuthorityCallableResponse> => {
  const session = guardAuthoringSession();
  const check = () => {
    session.check();
    assertCanPublish?.();
  };
  const transport = await import('./dailyRecordAuthorityTransport');
  check();
  return transport.invokeAuthority(operation, payload, check, {
    timeoutMs: DAILY_RECORD_AUTHORITY_CALLABLE_TIMEOUT_MS,
    readbackTimeoutMs: AUTHORITY_READBACK_TIMEOUT_MS,
    normalizeError: normalizeDailyRecordAuthorityError,
  });
};

export const saveDailyRecordWithClinicalAuthorityCallable = (
  payload: DailyRecordAuthorityCallablePayload,
  assertCanPublish?: () => void
): Promise<DailyRecordAuthorityCallableResponse> =>
  invokeAuthority('save', payload, assertCanPublish);

export const patchDailyRecordWithClinicalAuthorityCallable = (
  payload: DailyRecordAuthorityPatchCallablePayload,
  assertCanPublish?: () => void
): Promise<DailyRecordAuthorityCallableResponse> =>
  invokeAuthority('patch', payload, assertCanPublish);
