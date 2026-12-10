import { ErrorSeverity, isRetryableError } from '@/services/utils/errorService';

export type SyncErrorCategory = 'conflict' | 'authorization' | 'validation' | 'network' | 'unknown';

export class ConcurrencyError extends Error {
  constructor(
    message: string,
    readonly reason?: 'version_mismatch' | 'semantic_conflict'
  ) {
    super(message);
    this.name = 'ConcurrencyError';
  }
}

/** What the person whose edit lost to another device's value of the same field reads (SAVE-02). */
export const FIELD_CHANGED_ELSEWHERE_MESSAGE =
  'El campo cambió en otro equipo. Recarga el valor actual y vuelve a editar si corresponde.';
const FIELD_CHANGED_ELSEWHERE_CODE = 'daily_record_field_changed_elsewhere';

export const createFieldChangedElsewhereError = () =>
  Object.assign(new ConcurrencyError(FIELD_CHANGED_ELSEWHERE_MESSAGE, 'semantic_conflict'), {
    code: FIELD_CHANGED_ELSEWHERE_CODE,
  } as const);

export const isFieldChangedElsewhereError = (error: unknown): boolean =>
  error instanceof ConcurrencyError &&
  (error as { code?: unknown }).code === FIELD_CHANGED_ELSEWHERE_CODE;

const SAVED_BY_QUEUE_ROUTE_CODE = 'daily_record_saved_by_queue_route';

/**
 * A patch shape the direct write does not take while the authority separation is on (a movement
 * that frees a bed carries its list and the bed). A route, not a conflict: the day's queue task
 * saves it whole with its base version, and a newer version there leaves that task in conflict.
 */
export const createSavedByQueueRouteError = (message: string) =>
  Object.assign(new ConcurrencyError(message), { code: SAVED_BY_QUEUE_ROUTE_CODE } as const);

export const isSavedByQueueRouteError = (error: unknown): boolean =>
  error instanceof ConcurrencyError &&
  (error as { code?: unknown }).code === SAVED_BY_QUEUE_ROUTE_CODE;

export const createDailyRecordBaseReviewError = (message: string) =>
  Object.assign(new ConcurrencyError(message, 'semantic_conflict'), {
    code: 'sync_daily_record_base_review',
  } as const);

export interface SyncErrorClassification {
  code: string;
  message: string;
  category: SyncErrorCategory;
  severity: ErrorSeverity;
  retryable: boolean;
  recommendedAction: string;
}

const NON_RETRYABLE_CODES = [
  'permission-denied',
  'unauthenticated',
  'invalid-argument',
  'failed-precondition',
] as const;

const normalizeCode = (value: unknown): string => String(value || '').toLowerCase();

const normalizeMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  const value = (error as { message?: unknown })?.message;
  return typeof value === 'string' ? value : String(error || '');
};

const hasNetworkMessage = (message: string): boolean =>
  ['network', 'timeout', 'failed to fetch', 'offline'].some(fragment => message.includes(fragment));

const getCategory = (code: string, messageLower: string, name: string): SyncErrorCategory => {
  if (
    code === 'sync_ack_projection_conflict' ||
    name === 'concurrencyerror' ||
    messageLower.includes('concurrency conflict') ||
    messageLower.includes('modificado por otro usuario')
  ) {
    return 'conflict';
  }
  if (code.includes('permission-denied') || code.includes('unauthenticated')) {
    return 'authorization';
  }
  if (
    code === 'sync_ack_invalid_record' ||
    code === 'sync_ack_missing_projection' ||
    code.includes('invalid-argument') ||
    code.includes('failed-precondition')
  ) {
    return 'validation';
  }
  if (
    code.includes('unavailable') ||
    code.includes('deadline-exceeded') ||
    code.includes('resource-exhausted') ||
    code.includes('aborted') ||
    code.includes('internal') ||
    hasNetworkMessage(messageLower)
  ) {
    return 'network';
  }
  return 'unknown';
};

const getSeverity = (category: SyncErrorCategory): ErrorSeverity =>
  category === 'authorization' ? 'high' : 'medium';

const recommendedActions: Record<SyncErrorCategory, string> = {
  conflict: 'Revisar y resolver conflicto antes de reintentar.',
  authorization: 'Revisar permisos/reglas y sesión del usuario.',
  validation: 'Validar datos antes de reenviar la operación.',
  network: 'Esperar reconexión y reintentar automáticamente.',
  unknown: 'Revisar error y escalar si persiste.',
};

export const classifySyncError = (error: unknown): SyncErrorClassification => {
  const code = normalizeCode((error as { code?: unknown })?.code);
  const message = normalizeMessage(error);
  const messageLower = message.toLowerCase();
  const name = normalizeCode((error as { name?: unknown })?.name);
  const category = getCategory(code, messageLower, name);

  const retryableByCode = !NON_RETRYABLE_CODES.some(nonRetryable => code.includes(nonRetryable));
  const retryableByFallback = isRetryableError(error) || hasNetworkMessage(messageLower);

  return {
    code: code || 'unknown',
    message,
    category,
    severity: getSeverity(category),
    retryable: category !== 'conflict' && retryableByCode && retryableByFallback,
    recommendedAction: recommendedActions[category],
  };
};

export const buildSyncErrorSummary = (classification: SyncErrorClassification): string =>
  `[${classification.category}/${classification.code}] ${classification.message || 'Unknown error'}`;
