import type { SyncTask } from '../syncQueueTypes';
import { ensureDbReady, hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { SESSION_GENERATION_KEY } from '@/services/session/sessionStorageTransition';
import { clearSyncTaskRuntimeState } from './syncQueueTaskFactory';
import { hasPendingNursingHandoff } from './nursingHandoffTasks';

const captureSession = (owner: string) => {
  const guard = guardAuthoringSession({ message: 'La sesión cambió.' });
  const { generation } = guard.session;
  return () => {
    if (
      !generation ||
      guard.session.ownerKey !== owner ||
      !guard.isCurrent() ||
      generation !== localStorage.getItem(SESSION_GENERATION_KEY)
    )
      throw new Error('La sesión cambió.');
  };
};

const ownedPending = async (owner: string) =>
  hospitalDB.syncQueue
    .where('[ownerKey+status]')
    .anyOf(['PENDING', 'PROCESSING', 'FAILED', 'CONFLICT'].map(status => [owner, status]))
    .filter(hasPendingNursingHandoff)
    .toArray();

const requireQueue = async () => {
  await ensureDbReady();
  if (hospitalDB.syncQueue.db !== hospitalDB) throw new Error('La cola local no está disponible.');
};

/** Ten seconds includes loading, local reads and hung transport. An abort stops later sends. */
export const attemptNursingHandoffLogout = async (
  owner: string,
  label: string,
  signal?: AbortSignal
): Promise<boolean> => {
  const assertSession = captureSession(owner);
  const abort = new AbortController();
  const cancel = () => abort.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) abort.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const attempt = async () => {
    await requireQueue();
    assertSession();
    const count = await hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
      const tasks = await ownedPending(owner);
      assertSession();
      abort.signal.throwIfAborted();
      for (const task of tasks) {
        if (task.id !== undefined)
          await hospitalDB.syncQueue.update(task.id, {
            nursingHandoffOwnerLabel: label,
            ...(task.status === 'PENDING' && !task.preOutboxHoldState ? { nextAttemptAt: 0 } : {}),
            ...(task.status === 'FAILED' &&
            task.lastErrorCategory === 'network' &&
            !task.projectionReleased
              ? clearSyncTaskRuntimeState()
              : {}),
          });
      }
      assertSession();
      return tasks.length;
    });
    assertSession();
    if (abort.signal.aborted) return false;
    if (!count) return true;
    if (!navigator.onLine) return false;
    const { processSyncQueue } = await import('./publicSyncQueue');
    while (!abort.signal.aborted) {
      assertSession();
      // A busy worker may already own this send; its row must actually leave the queue.
      await processSyncQueue({ nursingHandoffOnly: true, signal: abort.signal });
      if (abort.signal.aborted) return false;
      assertSession();
      const remaining = await ownedPending(owner);
      assertSession();
      if (!remaining.length) return true;
      if (!navigator.onLine || abort.signal.aborted) return false;
      if (remaining.every(task => task.status === 'FAILED' || task.status === 'CONFLICT'))
        return false;
      await new Promise<void>(resolve => {
        // Another tab can complete the send. Queue-only changes may have no day event.
        const wait = setTimeout(done, 500);
        window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, done);
        function done() {
          clearTimeout(wait);
          window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, done);
          abort.signal.removeEventListener('abort', done);
          resolve();
        }
        abort.signal.addEventListener('abort', done, { once: true });
      });
    }
    return false;
  };
  try {
    return await Promise.race([
      attempt().catch(() => false),
      new Promise<boolean>(resolve => {
        timer = setTimeout(() => {
          abort.abort();
          resolve(false);
        }, 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    abort.abort();
  }
};

/** Only the original admitted owner can revive its logout-held nursing fields. */
export const resumeOwnedNursingHandoff = async (owner: string): Promise<string[]> => {
  const assertSession = captureSession(owner);
  await requireQueue();
  const { labels, resumed } = await hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    assertSession();
    const labels = new Set<string>();
    const retries: SyncTask[] = [];
    await hospitalDB.syncQueue
      .where('status')
      .notEqual('RETIRED')
      .each(task => {
        if (!hasPendingNursingHandoff(task)) return;
        const loggedOut = task.lastErrorCode === 'session_owner_logged_out';
        if (task.ownerKey !== owner) {
          if (
            task.ownerKey &&
            !task.ownerKey.startsWith('unattributed:') &&
            (task.projectionReleased || loggedOut)
          )
            labels.add(
              task.nursingHandoffOwnerLabel || task.ownerKey.replace(/^user:/, 'usuario ')
            );
          return;
        }
        if (
          task.status === 'FAILED' &&
          task.id !== undefined &&
          (loggedOut || (task.projectionReleased && task.lastErrorCategory === 'network'))
        ) {
          retries.push({
            ...task,
            ...clearSyncTaskRuntimeState(),
            retryCount: 0,
            nursingHandoffRecovery: true,
            projectionReleased: true,
          });
        }
      });
    assertSession();
    if (retries.length) await hospitalDB.syncQueue.bulkPut(retries);
    assertSession();
    return { labels: [...labels], resumed: retries.length > 0 };
  });
  assertSession();
  if (resumed) {
    const { processSyncQueue } = await import('./publicSyncQueue');
    assertSession();
    if (navigator.onLine) void processSyncQueue({ nursingHandoffOnly: true });
  }
  return labels;
};
