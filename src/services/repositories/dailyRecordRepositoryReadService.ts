import { getTabOwnerKey, guardAuthoringSession } from '@/services/session/authoringSession';
import { listOwnedLegacyDailyRecordTasks } from '@/services/storage/sync/cudyrArchiveOutbox';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { DailyRecord } from '@/types/domain/dailyRecord';
import {
  getRecordForDateStrict,
  captureLocalRecordBase,
  getPreviousDayRecord as getPreviousDayFromIndexedDB,
  getAllDates as getAllDatesFromIndexedDB,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import {
  readLocalRecordOverride,
  readLocalStorageFallbackRecord,
} from '@/shared/runtime/localRuntimeOverrides';
import {
  type DailyRecordReadResult,
  type LocalDailyRecordReadResult,
  assertDailyRecordDate,
} from '@/services/repositories/contracts/dailyRecordQueries';
import { measureRepositoryOperation } from '@/services/repositories/repositoryPerformance';
import { dailyRecordReadLogger } from '@/services/repositories/repositoryLoggers';
import {
  createLocalSyncHint,
  shouldHintLocalSync,
} from '@/services/observability/localSyncDiagnostics';
import {
  createLocalRuntimeReadResult,
  createNotFoundDailyRecordReadResult,
} from '@/services/repositories/dailyRecordReadResultController';
import { resolveRemoteGoldenPathReadResult } from '@/services/repositories/dailyRecordRemoteReadController';

const loadFirestoreRecordQueries = createCachedRuntimeLoader(
  () => import('@/services/storage/firestore/firestoreRecordQueries')
);
const loadDailyRecordRemoteLoader = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRemoteLoader')
);

// Dev-only: the first time a remote read fails on localhost (usually an incomplete
// localhost sign-in), emit one actionable hint. Never fires in test or production.
const emitLocalSyncHintOnce = createLocalSyncHint({
  shouldHint: () =>
    shouldHintLocalSync(
      import.meta.env.MODE,
      typeof window !== 'undefined' ? window.location.hostname : undefined
    ),
  warn: message => dailyRecordReadLogger.warn(message),
});

export const getForDate = async (
  date: string,
  syncFromRemote: boolean = true
): Promise<DailyRecord | null> => {
  const result = await getForDateWithMeta(date, syncFromRemote);
  return result.record;
};

/**
 * Reads the server-authoritative census without combining it with pending IndexedDB state.
 * Structural Rayen planning must start here: the ordinary golden read intentionally preserves
 * concurrent local edits and can therefore show one episode in both its old and new bed.
 */
export const getAuthoritativeForDate = async (date: string): Promise<DailyRecord | null> => {
  const localOverride = readLocalRecordOverride(date);
  if (localOverride) return localOverride;

  if (!isFirestoreEnabled()) {
    throw new Error(
      'La sincronización estructural con Eloísa requiere una versión autoritativa remota.'
    );
  }

  return measureRepositoryOperation(
    'dailyRecord.getAuthoritativeForDate',
    async () => {
      const { loadRemoteRecordWithFallback } = await loadDailyRecordRemoteLoader();
      return (await loadRemoteRecordWithFallback(date, { source: 'server' })).record;
    },
    { thresholdMs: 220, context: date }
  );
};

/**
 * Reads the exact local IndexedDB candidate without hydrating or combining it with Firestore.
 * Structural persistence uses it only to retain pending local fields while the remote record
 * remains authoritative for the episode-to-bed placement and CAS revision.
 */
export const getLocalForDate = async (date: string): Promise<DailyRecord | null> => {
  return readLocalStorageFallbackRecord(date) || getRecordForDateStrict(date);
};

export const getLocalForDateWithMeta = async (
  date: string
): Promise<LocalDailyRecordReadResult> => {
  const record = await getLocalForDate(date);
  const legacyTasks = await listOwnedLegacyDailyRecordTasks(getTabOwnerKey()).catch(() => {
    // empty-on-failure-allow optional-capability: legacy upgrade check is non-blocking when IndexedDB is unavailable.
    return [];
  });
  if (legacyTasks.length > 0) {
    const matchingTasks = legacyTasks.filter(task => {
      if (task.key === `daily:${date}` || task.key === `dailyRecord:${date}`) return true;
      const payload = task.payload as { date?: unknown } | undefined;
      return payload?.date === date;
    });
    const hasMatchingLegacyTask = matchingTasks.length > 0;
    const writeState = hasMatchingLegacyTask
      ? matchingTasks.some(task => String(task.status) === 'CONFLICT')
        ? 'conflict'
        : 'failed'
      : 'none';
    return {
      record,
      hasPendingWrites: hasMatchingLegacyTask,
      hasPendingWritesForDate: hasMatchingLegacyTask,
      writeState,
    };
  }
  return {
    record,
    hasPendingWrites: false,
    hasPendingWritesForDate: false,
    writeState: 'none',
  };
};

export const getForDateWithMeta = async (
  date: string,
  syncFromRemote: boolean = true
): Promise<DailyRecordReadResult> => {
  return measureRepositoryOperation(
    'dailyRecord.getForDate',
    async () => {
      assertDailyRecordDate(date, 'getForDate');
      const { isCurrent, check } = guardAuthoringSession();
      const localOverride = readLocalRecordOverride(date);
      if (localOverride) {
        dailyRecordReadLogger.warn(`Using local override record for ${date}`);
        return resolveRemoteGoldenPathReadResult({
          date,
          isCurrent,
          remoteReadResult: {
            record: localOverride,
            serverConfirmed: true,
            source: 'firestore',
            compatibilityTier: 'current_firestore',
            compatibilityIntensity: 'none',
            migrationRulesApplied: [],
            cachedLocally: false,
          },
        });
      }

      // Capture the edit base before the request, in parallel with loading the remote reader.
      const [base, loader] = await Promise.all([
        captureLocalRecordBase(date),
        syncFromRemote && isFirestoreEnabled() ? loadDailyRecordRemoteLoader() : null,
      ]);
      check();
      const local = base.kind === 'stored' ? base.record : null;
      if (!loader)
        return local
          ? createLocalRuntimeReadResult(date, local)
          : createNotFoundDailyRecordReadResult(date, 'not_requested');

      let remote;
      try {
        remote = await loader.loadRemoteRecordWithFallback(date, { base });
      } catch (error) {
        check();
        dailyRecordReadLogger.warn(`Remote fetch failed for ${date}`, error);
        emitLocalSyncHintOnce();
        if (!local) throw error;
        return createLocalRuntimeReadResult(date, local, 'retained');
      }
      // Candidate admission checks the session inside its transaction. A miss or echo skips it.
      if (!remote.record || remote.hasPendingWrites) check();
      return resolveRemoteGoldenPathReadResult({
        date,
        remoteReadResult: remote,
        base: remote.issuedAgainst ?? base,
        isCurrent,
      });
    },
    { thresholdMs: 120, context: date }
  );
};

type DateIndexFailure = 'local' | 'remote' | 'both';

const DATE_INDEX_FAILURE_MESSAGE: Record<DateIndexFailure, string> = {
  local: 'No se pudo leer la lista de días guardados en este equipo. Intente nuevamente.',
  remote:
    'No se pudo leer la lista de días del censo desde el servidor. Intente nuevamente con conexión.',
  both: 'No se pudo leer la lista de días del censo. Intente nuevamente.',
};

/** The date index was not read completely: a partial list would be planned as the whole history. */
class DailyRecordDateIndexIncompleteError extends Error {
  constructor(
    readonly failed: DateIndexFailure,
    readonly status: 'partial' | 'unavailable',
    cause: unknown
  ) {
    super(DATE_INDEX_FAILURE_MESSAGE[failed], { cause });
    this.name = 'DailyRecordDateIndexIncompleteError';
  }
}

const readCompleteDates = async (): Promise<string[]> => {
  const [local, remote] = await Promise.allSettled([
    getAllDatesFromIndexedDB(),
    isFirestoreEnabled()
      ? loadFirestoreRecordQueries().then(module => module.getAvailableDatesFromFirestore())
      : null,
  ]);
  let error: DailyRecordDateIndexIncompleteError;
  if (local.status === 'rejected') {
    error =
      remote.status === 'rejected'
        ? new DailyRecordDateIndexIncompleteError('both', 'unavailable', local.reason)
        : new DailyRecordDateIndexIncompleteError(
            'local',
            remote.value === null ? 'unavailable' : 'partial',
            local.reason
          );
  } else if (remote.status === 'rejected') {
    error = new DailyRecordDateIndexIncompleteError('remote', 'partial', remote.reason);
  } else {
    const dates = new Set(local.value);
    for (const date of remote.value ?? []) dates.add(date);
    return [...dates].sort().reverse();
  }
  dailyRecordReadLogger.warn(`Census date index ${error.status}`, error.cause);
  throw error;
};

// Concurrent callers share one in-flight read without caching a stale answer for later calls.
let availableDatesInFlight: Promise<string[]> | undefined;

/**
 * Whole history. Reserved for migrations and backfills that need every date. It rejects
 * unless both the local and (when enabled) the server index were read: a partial list
 * would be planned, analyzed or harmonized as if it were the whole history.
 */
export const getAvailableDates = async (): Promise<string[]> => {
  availableDatesInFlight ??= readCompleteDates().finally(() => {
    availableDatesInFlight = undefined;
  });
  return availableDatesInFlight;
};

export const getMonthRecords = async (
  year: number,
  monthZeroBased: number,
  throughDate?: string
): Promise<DailyRecord[]> => {
  if (!isFirestoreEnabled()) {
    return [];
  }

  const { getMonthRecordsFromFirestore } = await loadFirestoreRecordQueries();
  return getMonthRecordsFromFirestore(year, monthZeroBased, throughDate);
};

/**
 * The closest earlier census day, or not found when none exists locally or on the server.
 * A failed local or remote lookup rejects: it does not prove that there is no earlier day.
 */
export const getPreviousDayWithMeta = async (date: string): Promise<DailyRecordReadResult> => {
  assertDailyRecordDate(date, 'getPreviousDay');

  const localRecord = await getPreviousDayFromIndexedDB(date);

  if (isFirestoreEnabled()) {
    const { getPreviousRecordDateFromFirestore } = await loadFirestoreRecordQueries();
    const prevDate = await getPreviousRecordDateFromFirestore(date).catch(error => {
      if (localRecord) return null;
      throw error;
    });
    if (prevDate && (!localRecord || prevDate > localRecord.date)) {
      return getForDateWithMeta(prevDate);
    }
  }

  if (localRecord) {
    return createLocalRuntimeReadResult(localRecord.date, localRecord, 'previous');
  }

  return createNotFoundDailyRecordReadResult(date, 'missing');
};
