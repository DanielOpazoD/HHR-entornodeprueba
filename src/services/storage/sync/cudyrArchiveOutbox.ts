import { isFunctionsReloadRequired } from '@/services/firebase-runtime/functionsModuleLoader';
import {
  captureAuthoringSession,
  isAuthoringSessionCurrent,
  type AuthoringSession,
} from '@/services/session/authoringSession';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import type { FirestoreServiceRuntimePort } from '@/services/storage/firestore/firestoreServiceRuntime';
import {
  ensureDbReady,
  hospitalDB,
  isDatabaseInFallbackMode,
} from '@/services/storage/indexeddb/indexedDbCore';
import { buildSyncErrorSummary, classifySyncError } from '@/services/storage/syncErrorCatalog';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import { getSyncTabId } from '@/services/storage/sync/syncMutationIdentity';
import type { CudyrArchiveOutboxPayload } from '@/types/domain/cudyrHistory';

const LEASE_MS = 30_000;
const BASE_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 60_000;
const MAX_RETRIES = 5;
export const CUDYR_ARCHIVE_RETENTION_TTL_MS = 72 * 60 * 60 * 1000;

let isDraining = false;
let drainPending = false;
let onlineListenerBound = false;
let scheduledWakeupTimer: ReturnType<typeof setTimeout> | null = null;

const isOnline = (): boolean => (typeof navigator === 'undefined' ? true : navigator.onLine);

const clearScheduledWakeup = (): void => {
  if (scheduledWakeupTimer !== null) {
    clearTimeout(scheduledWakeupTimer);
    scheduledWakeupTimer = null;
  }
};

export const resetCudyrArchiveOutboxSchedulerForTests = (): void => {
  clearScheduledWakeup();
};

const bindOnlineDrainListener = (): void => {
  if (onlineListenerBound || typeof window === 'undefined') return;
  onlineListenerBound = true;
  window.addEventListener('online', () => {
    void drainCudyrArchiveOutbox();
  });
};

const scheduleWakeupAt = (
  targetAtMs: number,
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): void => {
  if (!isOnline()) return;
  clearScheduledWakeup();
  const delayMs = Math.max(50, targetAtMs - Date.now());
  const timer = setTimeout(() => {
    scheduledWakeupTimer = null;
    void drainCudyrArchiveOutbox(runtime);
  }, delayMs);
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  scheduledWakeupTimer = timer;
};

const scheduleNextCudyrArchiveWakeup = async (
  ownerKey: string,
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): Promise<void> => {
  clearScheduledWakeup();
  if (!isOnline() || isDatabaseInFallbackMode()) return;
  const rows = await hospitalDB.syncQueue
    .where('[ownerKey+type]')
    .equals([ownerKey, 'ARCHIVE_CUDYR'])
    .toArray();
  let earliest: number | null = null;
  for (const row of rows) {
    let candidateAt: number | null = null;
    if (
      row.status === 'PENDING' &&
      (row.lastErrorAction !== 'reload_functions' || !isFunctionsReloadRequired())
    ) {
      candidateAt = Math.max(row.nextAttemptAt ?? 0, row.preOutboxHoldUntil ?? 0);
    } else if (row.status === 'PROCESSING' && typeof row.leaseUntil === 'number') {
      candidateAt = row.leaseUntil;
    }
    if (candidateAt !== null && (earliest === null || candidateAt < earliest)) {
      earliest = candidateAt;
    }
  }
  if (earliest !== null) {
    scheduleWakeupAt(earliest, runtime);
  }
};

const nextBackoffDelayMs = (attempt: number): number => {
  const base = Math.min(
    BASE_RETRY_DELAY_MS * Math.pow(2, Math.min(Math.max(attempt - 1, 0), 8)),
    MAX_RETRY_DELAY_MS
  );
  return base + Math.random() * 500;
};

const isReadyForClaim = (task: SyncTask, now: number): boolean => {
  if (task.type !== 'ARCHIVE_CUDYR' || task.id === undefined) return false;
  if ((task.preOutboxHoldUntil ?? 0) > now) return false;
  if (task.status === 'PENDING') {
    return (
      (task.nextAttemptAt ?? 0) <= now &&
      (task.lastErrorAction !== 'reload_functions' || !isFunctionsReloadRequired())
    );
  }
  return task.status === 'PROCESSING' && (task.leaseUntil ?? 0) <= now;
};

export const enqueueCudyrArchiveTask = async (
  payload: CudyrArchiveOutboxPayload,
  options: { authoringSession: AuthoringSession; holdForMs?: number }
): Promise<{ accepted: boolean; key: string }> => {
  const key = `cudyr:${payload.id}`;
  const { authoringSession, holdForMs = 30_000 } = options;
  if (!authoringSession.ownerKey || !isAuthoringSessionCurrent(authoringSession)) {
    return { accepted: false, key };
  }
  await ensureDbReady();
  if (!isAuthoringSessionCurrent(authoringSession) || isDatabaseInFallbackMode()) {
    return { accepted: false, key };
  }
  const now = Date.now();
  const row: SyncTask = {
    opId: `ARCHIVE_CUDYR:${key}:${now}`,
    type: 'ARCHIVE_CUDYR',
    key,
    ownerKey: authoringSession.ownerKey,
    writerRole: authoringSession.writerRole,
    payload,
    timestamp: now,
    retryCount: 0,
    status: 'PENDING',
    nextAttemptAt: holdForMs > 0 ? now + holdForMs : 0,
    preOutboxHoldUntil: holdForMs > 0 ? now + holdForMs : undefined,
  };
  await hospitalDB.syncQueue.add(row);
  bindOnlineDrainListener();
  if (holdForMs > 0) {
    scheduleWakeupAt(now + holdForMs);
  }
  return { accepted: true, key };
};

export const deletePendingCudyrArchiveByKey = async (
  key: string,
  ownerKey: string
): Promise<boolean> => {
  await ensureDbReady();
  return hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const matches = await hospitalDB.syncQueue
      .where('[ownerKey+type]')
      .equals([ownerKey, 'ARCHIVE_CUDYR'])
      .filter(row => row.key === key && row.status === 'PENDING' && row.id !== undefined)
      .toArray();
    if (!matches.length) return false;
    await Promise.all(matches.map(row => hospitalDB.syncQueue.delete(row.id!)));
    return true;
  });
};

export const releaseCudyrArchiveHoldByKey = async (
  key: string,
  ownerKey: string
): Promise<boolean> => {
  await ensureDbReady();
  return hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const matches = await hospitalDB.syncQueue
      .where('[ownerKey+type]')
      .equals([ownerKey, 'ARCHIVE_CUDYR'])
      .filter(row => row.key === key && row.status === 'PENDING' && row.id !== undefined)
      .toArray();
    if (!matches.length) return false;
    await Promise.all(
      matches.map(row =>
        hospitalDB.syncQueue.update(row.id!, {
          nextAttemptAt: 0,
          preOutboxHoldUntil: undefined,
        })
      )
    );
    return true;
  });
};

const claimNextCudyrArchiveTask = async (ownerKey: string): Promise<SyncTask | null> => {
  const now = Date.now();
  const leaseOwner = getSyncTabId();
  return hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const candidates = (
      await hospitalDB.syncQueue
        .where('[ownerKey+type]')
        .equals([ownerKey, 'ARCHIVE_CUDYR'])
        .filter(task => isReadyForClaim(task, now))
        .toArray()
    ).sort((left, right) => left.timestamp - right.timestamp);
    const candidate = candidates[0];
    if (!candidate || candidate.id === undefined) return null;
    const attemptId = `cudyr_${now}_${Math.random().toString(36).slice(2, 10)}`;
    const claimed: SyncTask = {
      ...candidate,
      status: 'PROCESSING',
      leaseOwner,
      leaseUntil: now + LEASE_MS,
      attemptId,
      processingStartedAt: now,
      retainedAt: undefined,
    };
    await hospitalDB.syncQueue.put(claimed);
    return claimed;
  });
};

const completeClaimedCudyrArchiveTask = async (task: SyncTask): Promise<void> => {
  if (task.id === undefined) return;
  await hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const current = await hospitalDB.syncQueue.get(task.id!);
    if (!current || current.attemptId !== task.attemptId) return;
    await hospitalDB.syncQueue.delete(task.id!);
  });
};

const failClaimedCudyrArchiveTask = async (task: SyncTask, error: unknown): Promise<void> => {
  if (task.id === undefined) return;
  const now = Date.now();
  const classification = classifySyncError(error);
  const errorMeta = {
    error: buildSyncErrorSummary(classification),
    lastErrorCode: classification.code,
    lastErrorCategory: classification.category,
    lastErrorSeverity: classification.severity,
    lastErrorAction: classification.recommendedAction,
    lastErrorAt: now,
    leaseOwner: undefined,
    leaseUntil: undefined,
    attemptId: undefined,
    processingStartedAt: undefined,
  };

  let status: SyncTask['status'] = 'FAILED';
  let retryCount = task.retryCount;
  let nextAttemptAt: number | undefined;

  if (isFunctionsReloadRequired() && classification.category === 'network') {
    status = 'PENDING';
    nextAttemptAt = now + MAX_RETRY_DELAY_MS;
    errorMeta.lastErrorAction = 'reload_functions';
  } else if (classification.category === 'network' && !classification.code.includes('internal')) {
    status = 'PENDING';
    nextAttemptAt = now + nextBackoffDelayMs(retryCount + 1);
  } else if (classification.retryable && retryCount + 1 < MAX_RETRIES) {
    status = 'PENDING';
    retryCount += 1;
    nextAttemptAt = now + nextBackoffDelayMs(retryCount);
  } else {
    retryCount += 1;
  }

  await hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const current = await hospitalDB.syncQueue.get(task.id!);
    if (!current || current.attemptId !== task.attemptId) return;
    await hospitalDB.syncQueue.put({
      ...current,
      ...errorMeta,
      status,
      retryCount,
      nextAttemptAt,
    });
  });
};

export const drainCudyrArchiveOutbox = async (
  runtime: FirestoreServiceRuntimePort = defaultFirestoreServiceRuntime
): Promise<void> => {
  bindOnlineDrainListener();
  if (!isOnline()) return;
  if (isDraining) {
    drainPending = true;
    return;
  }
  isDraining = true;
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) return;
    do {
      drainPending = false;
      const session = captureAuthoringSession();
      if (!session?.ownerKey || !isAuthoringSessionCurrent(session)) return;
      while (isOnline() && isAuthoringSessionCurrent(session)) {
        const claimed = await claimNextCudyrArchiveTask(session.ownerKey);
        if (!claimed) break;
        try {
          const { replayCudyrArchive } =
            await import('@/services/storage/sync/cudyrArchiveTransport');
          await replayCudyrArchive(claimed, runtime);
          if (isAuthoringSessionCurrent(session)) {
            await completeClaimedCudyrArchiveTask(claimed);
          }
        } catch (error) {
          await failClaimedCudyrArchiveTask(claimed, error);
        }
      }
      if (isAuthoringSessionCurrent(session)) {
        await scheduleNextCudyrArchiveWakeup(session.ownerKey, runtime);
      }
    } while (drainPending && isOnline());
  } finally {
    isDraining = false;
  }
};

export const markOwnedCudyrArchivesRetained = async (
  ownerKey: string | null,
  now: number = Date.now()
): Promise<number> => {
  if (!ownerKey) return 0;
  clearScheduledWakeup();
  await ensureDbReady();
  return hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const owned = await hospitalDB.syncQueue
      .filter(row => row.ownerKey === ownerKey && row.status !== 'RETIRED' && row.id !== undefined)
      .toArray();
    await Promise.all(
      owned.map(row =>
        hospitalDB.syncQueue.update(row.id!, {
          retainedAt: row.retainedAt ?? now,
          preOutboxHoldUntil: undefined,
          leaseOwner: undefined,
          leaseUntil: undefined,
          attemptId: undefined,
          processingStartedAt: undefined,
          ...(row.type === 'ARCHIVE_CUDYR' && row.status === 'PROCESSING'
            ? { status: 'PENDING' as const, nextAttemptAt: 0 }
            : {}),
        })
      )
    );
    return owned.length;
  });
};

export const purgeExpiredCudyrArchiveTasks = async (now: number = Date.now()): Promise<number> => {
  await ensureDbReady();
  return hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const expired = await hospitalDB.syncQueue
      .filter(row => {
        if (row.id === undefined) return false;
        if (row.type === 'ARCHIVE_CUDYR') {
          return (
            typeof row.retainedAt === 'number' &&
            now - row.retainedAt >= CUDYR_ARCHIVE_RETENTION_TTL_MS
          );
        }
        // Bounded 72-hour cleanup for any pre-F4 legacy queue rows left in upgrading browsers.
        const anchor = typeof row.retainedAt === 'number' ? row.retainedAt : row.timestamp;
        return typeof anchor === 'number' && now - anchor >= CUDYR_ARCHIVE_RETENTION_TTL_MS;
      })
      .toArray();
    if (!expired.length) return 0;
    await Promise.all(expired.map(row => hospitalDB.syncQueue.delete(row.id!)));
    return expired.length;
  });
};

export const listOwnedLegacyDailyRecordTasks = async (
  ownerKey: string | null
): Promise<SyncTask[]> => {
  if (!ownerKey) return [];
  await ensureDbReady();
  if (isDatabaseInFallbackMode()) return [];
  return hospitalDB.syncQueue
    .where('[ownerKey+type]')
    .equals([ownerKey, 'UPDATE_DAILY_RECORD'])
    .filter(row => row.status !== 'RETIRED')
    .toArray();
};

export const dismissOwnedLegacyDailyRecordTasks = async (
  ownerKey: string | null
): Promise<number> => {
  if (!ownerKey) return 0;
  await ensureDbReady();
  if (isDatabaseInFallbackMode()) return 0;
  return hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    const legacy = await hospitalDB.syncQueue
      .where('[ownerKey+type]')
      .equals([ownerKey, 'UPDATE_DAILY_RECORD'])
      .filter(row => row.id !== undefined)
      .toArray();
    if (!legacy.length) return 0;
    await Promise.all(legacy.map(row => hospitalDB.syncQueue.delete(row.id!)));
    return legacy.length;
  });
};

export const countPendingCudyrArchiveTasks = async (
  ownerKey?: string | null
): Promise<{ pending: number; failed: number }> => {
  await ensureDbReady();
  const rows = ownerKey
    ? await hospitalDB.syncQueue
        .where('[ownerKey+type]')
        .equals([ownerKey, 'ARCHIVE_CUDYR'])
        .filter(row => row.status !== 'RETIRED')
        .toArray()
    : await hospitalDB.syncQueue
        .filter(row => row.type === 'ARCHIVE_CUDYR' && row.status !== 'RETIRED')
        .toArray();
  let pending = 0;
  let failed = 0;
  for (const row of rows) {
    if (row.status === 'FAILED') failed += 1;
    else pending += 1;
  }
  return { pending, failed };
};
