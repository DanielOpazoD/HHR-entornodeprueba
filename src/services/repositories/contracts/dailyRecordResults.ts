import type { DailyRecord } from '@/types/domain/dailyRecord';
import { resolveApplicationOutcomeMessage } from '@/shared/contracts/applicationOutcomeMessage';

const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const assertDate = (date: string, operation: string): void => {
  if (!date || !ISO_DATE_REGEX.test(date)) {
    throw new Error(`[RepositoryContract] Invalid date format for ${operation}: "${date}"`);
  }
};

/**
 * What a full save or a partial update left, decided once by the repository that wrote it.
 * `savedHere`: its producer recorded a copy on this computer. `confirmed`: the server holds it
 * (`stale`: this computer's copy could not follow). `local`: not refused, and the queue sends it
 * by itself; without `savedHere` the producer recorded no copy, so the box says error and the
 * notice «not saved». `held`: kept here, waiting for a person or for its author. `not_saved`: not
 * on the day: blocked, not stored, or its session ended first.
 */
export type DailyRecordWriteResult = {
  date: string;
  savedHere: boolean;
  userSafeMessage?: string;
  /** The producer's own error; a blocked write keeps its class (regression, version, validation). */
  blockingError?: Error;
  /** Another writer changed the day first: the caller's error travels as `ConcurrencyError`. */
  concurrencyConflict?: true;
  /** Exact server-confirmed state returned or read back after the write, when available. */
  confirmedRecord?: DailyRecord;
  /** Local projection rebased onto that confirmed state while other local work is pending. */
  localProjectionRecord?: DailyRecord;
} & (
  | { state: 'confirmed'; localCopy: 'current' | 'stale' }
  | { state: 'local'; cause: 'stored' | 'retrying' | 'merged' | 'queue_route' }
  | { state: 'held'; reason: 'field_changed_elsewhere' | 'session_changed' | 'needs_review' }
  | { state: 'not_saved'; reason: 'blocked' | 'session_changed' | 'local_failed' }
);

export interface InitializeDayResult {
  date: string;
  outcome: 'clean' | 'repaired';
  sourceDate?: string;
}

export interface CopyPatientResult {
  sourceDate: string;
  targetDate: string;
  outcome: 'clean' | 'repaired';
}

export const createInitializeDayResult = (input: InitializeDayResult): InitializeDayResult => {
  assertDate(input.date, 'initializeDay result');
  return input;
};

export const createCopyPatientResult = (input: CopyPatientResult): CopyPatientResult => {
  assertDate(input.sourceDate, 'copyPatient source result');
  assertDate(input.targetDate, 'copyPatient target result');
  return input;
};

/**
 * A write that cannot safely continue the caller's workflow, even if it returned a result. A
 * session that ended during a direct send keeps the edit in its author's queue and is not one.
 */
export const isDailyRecordWriteRejectedResult = (
  result: DailyRecordWriteResult | null | undefined
): boolean =>
  Boolean(
    result &&
    (result.state === 'not_saved' ||
      (result.state === 'held' && result.reason === 'needs_review') ||
      (result.state === 'confirmed' && result.localCopy === 'stale'))
  );

/**
 * The only conversion of a write result into the error its caller throws: the producer's own
 * error when it attached one, otherwise the result's message (or `fallbackMessage`). A conflict
 * with another writer travels named `ConcurrencyError`, which Rayen's replan loop retries on a
 * fresh read; a producer's error that already has its own class keeps it.
 */
export const toDailyRecordWriteError = (
  result: DailyRecordWriteResult,
  fallbackMessage: string
): Error => {
  const error =
    result.blockingError ?? new Error(resolveApplicationOutcomeMessage(result, fallbackMessage));
  if (result.concurrencyConflict && error.name === 'Error') {
    error.name = 'ConcurrencyError';
  }
  return error;
};

/**
 * What `save`/`updatePartial` callers get: the write throws when it was blocked or its producer
 * attached an error. A refusal that kept this computer's copy for review resolves here; the census
 * flow (`assertDailyRecordWriteAccepted`) is the caller that stops on it.
 */
export const assertDailyRecordRepositoryWriteAccepted = (result: DailyRecordWriteResult): void => {
  if (result.blockingError || (result.state === 'not_saved' && result.reason === 'blocked')) {
    throw toDailyRecordWriteError(
      result,
      'La actualización quedó bloqueada por una validación de consistencia.'
    );
  }
};
