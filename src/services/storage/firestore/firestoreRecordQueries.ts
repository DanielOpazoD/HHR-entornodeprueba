import { recordCensusServerSnapshot } from '@/shared/runtime/censusStartupPerf';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';
import {
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  documentId,
  limit as limitTo,
  onSnapshot,
  orderBy,
  query,
  startAfter,
  where,
  type Query,
  type QueryDocumentSnapshot,
  type QueryConstraint,
} from 'firebase/firestore';
import { DailyRecord } from '@/types/domain/dailyRecord';
import { addCalendarDays, isCalendarDate } from '@/utils/clinicalDateUtils';
import { COLLECTIONS, getActiveHospitalId } from '@/constants/firestorePaths';
import {
  docToRecord,
  getRecordDocRef,
  getRecordsCollection,
} from '@/services/storage/firestore/firestoreShared';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import { observeDailyRecordServerSnapshot } from '@/services/storage/firestore/dailyRecordSizeTelemetry';
import { firestoreQueryLogger } from '@/services/storage/storageLoggers';
import { classifySyncError } from '@/services/storage/syncErrorCatalog';
import { reportBasicReadPermissionDenied } from '@/services/auth/sessionPermissionStormDetector';

const logFirestoreQueryError = (
  operation: string,
  error: unknown,
  context?: Record<string, unknown>
): void => {
  firestoreQueryLogger.error(`Firestore query failed: ${operation}`, {
    error,
    ...(context || {}),
  });
  // Las lecturas del censo las permite TODO rol autorizado: una denegación aquí
  // es señal de sesión sin permisos, no de un permiso faltante por rol.
  if (classifySyncError(error).category === 'authorization')
    reportBasicReadPermissionDenied(`records:${operation}`, { error });
};

export interface FirestoreSingleRecordReadResult {
  status: 'resolved' | 'missing' | 'failed';
  serverConfirmed: boolean;
  record: DailyRecord | null;
  error?: unknown;
  hasPendingWrites?: boolean;
}

export interface FirestoreRecordSnapshotMetadata {
  hasPendingWrites: boolean;
  fromCache: boolean;
}

export const isServerConfirmedSnapshot = (metadata?: FirestoreRecordSnapshotMetadata): boolean =>
  metadata?.fromCache === false && metadata.hasPendingWrites === false;

/**
 * Maximum window during which an ordinary initial point read (`source: 'default'`)
 * waits for an already-open `onSnapshot` listener on the same hospital+date to
 * deliver its first server-confirmed snapshot before issuing a fallback `getDoc`.
 * Eliminates the cold-cache shift-change double download (`onSnapshot` + `getDoc`)
 * while preserving bounded fallback if the listener stalls or errors.
 */
const INITIAL_SERVER_LISTENER_COALESCE_WINDOW_MS = 1_200;

interface PendingInitialServerListener {
  startedAt: number;
  promise: Promise<FirestoreSingleRecordReadResult | null>;
  deliver: (result: FirestoreSingleRecordReadResult) => void;
  cancel: () => void;
}

const pendingInitialServerListeners = new Map<string, PendingInitialServerListener>();

const getInitialServerListenerKey = (date: string): string => `${getActiveHospitalId()}:${date}`;

const isBrowserOffline = (): boolean =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

const awaitActiveInitialServerListener = async (
  date: string
): Promise<FirestoreSingleRecordReadResult | null> => {
  if (isBrowserOffline()) {
    return null;
  }
  const key = getInitialServerListenerKey(date);
  const pending = pendingInitialServerListeners.get(key);
  if (!pending) {
    return null;
  }
  const remainingMs = INITIAL_SERVER_LISTENER_COALESCE_WINDOW_MS - (Date.now() - pending.startedAt);
  if (remainingMs <= 0) {
    pending.cancel();
    return null;
  }
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<null>(resolve => {
    timeoutId = setTimeout(() => resolve(null), remainingMs);
  });
  try {
    return await Promise.race([pending.promise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
};

interface FirestoreSingleRecordReadOptions {
  /** Bypasses local Firestore cache when an accepted write needs an authoritative readback. */
  source?: 'default' | 'server';
}

export const getRecordFromFirestoreDetailed = async (
  date: string,
  options: FirestoreSingleRecordReadOptions = {}
): Promise<FirestoreSingleRecordReadResult> => {
  try {
    if (options.source !== 'server') {
      const coalesced = await awaitActiveInitialServerListener(date);
      if (coalesced) {
        return coalesced;
      }
    }

    const docRef = getRecordDocRef(date);
    const docSnap =
      options.source === 'server' ? await getDocFromServer(docRef) : await getDoc(docRef);

    const metadata = docSnap.metadata;
    const serverConfirmed = isServerConfirmedSnapshot(metadata);
    if (options.source === 'server' && !serverConfirmed) {
      throw new Error(`Server confirmation unavailable for ${date}`);
    }

    if (docSnap.exists()) {
      return {
        status: 'resolved',
        serverConfirmed,
        hasPendingWrites: metadata?.hasPendingWrites === true,
        record: docToRecord(docSnap.data(), date),
      };
    }

    return {
      status: 'missing',
      serverConfirmed,
      record: null,
    };
  } catch (error) {
    logFirestoreQueryError('getRecord', error, { date });
    return {
      status: 'failed',
      serverConfirmed: false,
      record: null,
      error,
    };
  }
};

/**
 * Census document ids answered by the server. The SDK cache only holds the days this computer
 * has read, so a cached answer (offline, or a cold cache) would list too few days or none, and
 * look like a complete history or a missing previous day. Without the server it throws.
 */
const readServerCensusDateIds = async (censusQuery: Query): Promise<string[]> => {
  const snapshot = await getDocsFromServer(censusQuery);
  if (snapshot.metadata.fromCache !== false) {
    throw new Error('La lista de días del censo no vino confirmada por el servidor.');
  }
  return snapshot.docs.map(docItem => docItem.id);
};

/**
 * Reads every census document in history to keep only the document ids. The Web SDK
 * has no field projection, so this is expensive and grows by one document per day.
 * Reserved for migrations and backfills that genuinely need the whole range. A failed
 * or unconfirmed read throws: an empty list would look like a hospital without census days.
 */
export const getAvailableDatesFromFirestore = async (): Promise<string[]> => {
  try {
    return (await readServerCensusDateIds(query(getRecordsCollection()))).sort().reverse();
  } catch (error) {
    logFirestoreQueryError('getAvailableDates', error);
    throw error;
  }
};

/**
 * Census document ids are ISO dates, so a bounded id range reads only a recent window
 * instead of the whole history. Descending id order needs a composite index that this
 * project does not define, so the window is read ascending and reversed in memory.
 */
export const RECENT_CENSUS_WINDOW_DAYS = 30;

export const shiftIsoDate = (date: string, deltaDays: number): string =>
  isCalendarDate(date) ? addCalendarDays(date, deltaDays) : date;

const readCensusDateWindow = async (fromDate: string, beforeDate?: string): Promise<string[]> => {
  const constraints = [where(documentId(), '>=', fromDate)];
  if (beforeDate) {
    constraints.push(where(documentId(), '<', beforeDate));
  }
  const q = query(
    getRecordsCollection(),
    ...constraints,
    orderBy(documentId()),
    limitTo(RECENT_CENSUS_WINDOW_DAYS + 5)
  );
  return (await readServerCensusDateIds(q)).sort();
};

/**
 * Closest earlier census date, confirmed by the server. Reads a bounded 30-day window; only a
 * confirmed empty window (genuine gap longer than 30 days) falls back to the full date scan.
 * Transient read/network errors propagate directly instead of triggering a second doomed full scan.
 */
export const getPreviousRecordDateFromFirestore = async (date: string): Promise<string | null> => {
  try {
    const from = shiftIsoDate(date, -RECENT_CENSUS_WINDOW_DAYS);
    const windowDates = await readCensusDateWindow(from, date);
    const latestWindowDate = windowDates[windowDates.length - 1];
    if (latestWindowDate) {
      return latestWindowDate;
    }
  } catch (error) {
    logFirestoreQueryError('getPreviousRecordDate', error);
    throw error;
  }

  const allDates = await getAvailableDatesFromFirestore();
  return allDates.find(candidate => candidate < date) ?? null;
};

export const getRecordFromFirestore = async (
  date: string,
  options: FirestoreSingleRecordReadOptions = {}
): Promise<DailyRecord | null> => {
  const result = await getRecordFromFirestoreDetailed(date, options);
  return result.record;
};

/** Complete server traversal in bounded batches; cancellation stops future batches. */
export async function* getRecordPagesFromFirestore(
  signal?: AbortSignal
): AsyncGenerator<DailyRecord[]> {
  const pageSize = 20;
  let cursor: QueryDocumentSnapshot | undefined;
  try {
    const collectionRef = getRecordsCollection();
    while (true) {
      signal?.throwIfAborted();
      const constraints: QueryConstraint[] = [orderBy('date', 'desc'), limitTo(pageSize)];
      if (cursor) constraints.push(startAfter(cursor));
      const snapshot = await getDocsFromServer(query(collectionRef, ...constraints));
      signal?.throwIfAborted();
      yield mapFirestoreRecords(snapshot, docToRecord);
      signal?.throwIfAborted();
      if (snapshot.size < pageSize) return;
      cursor = snapshot.docs[snapshot.docs.length - 1];
    }
  } catch (error) {
    if (!signal?.aborted) logFirestoreQueryError('getRecordPages', error);
    throw error;
  }
}

/** A cache/pending batch is available only as a local fallback, never remote evidence. */
export class UnconfirmedDailyRecordRangeError extends Error {}

export const getRecordsRangeFromFirestore = async (
  startDate: string,
  endDate: string,
  options: { requireServer?: boolean; byDocumentId?: boolean } = {}
): Promise<DailyRecord[]> => {
  try {
    const key = options.byDocumentId ? documentId() : 'date';
    const q = query(
      getRecordsCollection(),
      where(key, '>=', startDate),
      where(key, '<=', endDate),
      orderBy(key, 'asc')
    );

    const querySnapshot = await (options.requireServer ? getDocsFromServer(q) : getDocs(q));
    if (!isServerConfirmedSnapshot(querySnapshot.metadata)) {
      throw new UnconfirmedDailyRecordRangeError(
        'No se pudo confirmar el período con el servidor. Reintente con conexión.'
      );
    }
    const records = mapFirestoreRecords(querySnapshot.docs, docToRecord);
    if (
      options.byDocumentId &&
      querySnapshot.docs.some((document, index) => records[index]?.date !== document.id)
    ) {
      throw new UnconfirmedDailyRecordRangeError(
        'El período contiene un registro que requiere verificación por fecha.'
      );
    }
    return records;
  } catch (error) {
    if (!(error instanceof UnconfirmedDailyRecordRangeError))
      logFirestoreQueryError('getRecordsRange', error, { startDate, endDate });
    throw error;
  }
};

/** A month that could not be read from the server. It is never a month without records. */
export class CensusMonthUnavailableError extends Error {
  constructor(year: number, monthZeroBased: number, cause: unknown) {
    super(
      `No se pudieron leer los registros de ${String(monthZeroBased + 1).padStart(2, '0')}-${year} desde el servidor. Revisa la conexión y vuelve a intentar.`,
      { cause }
    );
    this.name = 'CensusMonthUnavailableError';
  }
}

/**
 * Every census day of a month, read from the server. It feeds the census email, the census Excel
 * and the monthly backups, so a failed read throws instead of looking like a month without records:
 * an empty or cached month would send or archive an incomplete census without warning.
 */
export const getMonthRecordsFromFirestore = async (
  year: number,
  month: number,
  throughDate?: string
): Promise<DailyRecord[]> => {
  const { startDate, endDate } = buildFirestoreMonthDateRange(year, month);
  try {
    const limit = throughDate && throughDate < endDate ? throughDate : endDate;
    return await getRecordsRangeFromFirestore(startDate, limit, { requireServer: true });
  } catch (error) {
    throw new CensusMonthUnavailableError(year, month, error);
  }
};

export const subscribeToRecord = (
  date: string,
  callback: (
    record: DailyRecord | null,
    hasPendingWrites: boolean,
    metadata?: FirestoreRecordSnapshotMetadata
  ) => void,
  onError?: (error: unknown) => void
): (() => void) => {
  const docRef = getRecordDocRef(date);
  const listenerKey = getInitialServerListenerKey(date);

  let settled = false;
  let resolveInitial!: (result: FirestoreSingleRecordReadResult | null) => void;
  const initialPromise = new Promise<FirestoreSingleRecordReadResult | null>(resolve => {
    resolveInitial = resolve;
  });
  const finishInitial = (result: FirestoreSingleRecordReadResult | null) => {
    if (settled) return;
    settled = true;
    if (pendingInitialServerListeners.get(listenerKey) === entry) {
      pendingInitialServerListeners.delete(listenerKey);
    }
    resolveInitial(result);
  };
  const entry: PendingInitialServerListener = {
    startedAt: Date.now(),
    promise: initialPromise,
    deliver: result => finishInitial(result),
    cancel: () => finishInitial(null),
  };
  pendingInitialServerListeners.get(listenerKey)?.cancel();
  pendingInitialServerListeners.set(listenerKey, entry);

  let cancelIdleTelemetry: (() => void) | null = null;
  const unsubscribe = onSnapshot(
    docRef,
    { includeMetadataChanges: true },
    docSnap => {
      const metadata = {
        hasPendingWrites: docSnap.metadata.hasPendingWrites,
        fromCache: docSnap.metadata.fromCache,
      };
      recordCensusServerSnapshot(
        date,
        metadata.fromCache,
        metadata.hasPendingWrites,
        docSnap.exists()
      );
      const serverConfirmed = isServerConfirmedSnapshot(metadata);
      if (docSnap.exists()) {
        const data = docSnap.data();
        const record = docToRecord(data, date);
        if (serverConfirmed) {
          entry.deliver({
            status: 'resolved',
            serverConfirmed: true,
            hasPendingWrites: false,
            record,
          });
        }
        callback(record, metadata.hasPendingWrites, metadata);
        if (serverConfirmed) {
          cancelIdleTelemetry?.();
          cancelIdleTelemetry = scheduleWhenIdle(() => {
            cancelIdleTelemetry = null;
            try {
              observeDailyRecordServerSnapshot(date, data);
            } catch {
              // Measurement only: it must never break the census listener.
            }
          }, 1_000);
        }
      } else {
        if (serverConfirmed) {
          entry.deliver({
            status: 'missing',
            serverConfirmed: true,
            record: null,
          });
        }
        callback(null, metadata.hasPendingWrites, metadata);
      }
    },
    error => {
      entry.cancel();
      logFirestoreQueryError('subscribeToRecord', error, { date });
      try {
        onError?.(error);
      } catch {
        firestoreQueryLogger.warn('Record listener error handler failed', { date });
      }
    }
  );

  return () => {
    cancelIdleTelemetry?.();
    cancelIdleTelemetry = null;
    entry.cancel();
    unsubscribe();
  };
};

export const isFirestoreAvailable = async (): Promise<boolean> => {
  try {
    const docRef = doc(
      defaultFirestoreServiceRuntime.getDb(),
      COLLECTIONS.HOSPITALS,
      getActiveHospitalId()
    );
    await getDoc(docRef);
    return true;
  } catch (_error) {
    return false;
  }
};

const padDatePart = (value: number): string => String(value).padStart(2, '0');

export const buildFirestoreMonthDateRange = (
  year: number,
  monthIndex: number
): { startDate: string; endDate: string } => ({
  startDate: `${year}-${padDatePart(monthIndex + 1)}-01`,
  endDate: `${year}-${padDatePart(monthIndex + 1)}-31`,
});

type FirestoreDocLike<T> = { id: string; data: () => T };

export const mapFirestoreRecords = <T>(
  docsOrSnapshot:
    | Array<FirestoreDocLike<T>>
    | {
        docs?: Array<FirestoreDocLike<T>>;
        forEach?: (callback: (doc: FirestoreDocLike<T>) => void) => void;
      },
  mapper: (data: T, id: string) => DailyRecord
): DailyRecord[] => {
  if (Array.isArray(docsOrSnapshot)) {
    return docsOrSnapshot.map(docItem => mapper(docItem.data(), docItem.id));
  }

  if (Array.isArray(docsOrSnapshot.docs)) {
    return docsOrSnapshot.docs.map(docItem => mapper(docItem.data(), docItem.id));
  }

  if (typeof docsOrSnapshot.forEach === 'function') {
    const items: DailyRecord[] = [];
    docsOrSnapshot.forEach(docItem => {
      items.push(mapper(docItem.data(), docItem.id));
    });
    return items;
  }

  return [];
};
