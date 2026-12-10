import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { dispatchDailyRecordStoreChanged } from '@/services/storage/indexeddb/indexedDbRecordEvents';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import { clearSyncTaskRuntimeState } from '@/services/storage/sync/syncQueueTaskFactory';
import {
  isClosedNurseWindowRefusal,
  requiresDailyRecordBaseReview,
} from '@/services/storage/sync/dailyRecordBaseReview';
import { isAdmittedOwner } from '@/services/session/authoringSession';

/**
 * Estados de cuarentena de la cola y sus operaciones de recuperación.
 *
 * Una tarea FAILED/CONFLICT no reintenta sola (eso es lo que la hace
 * cuarentena y no un loop de píldora venenosa), pero tampoco puede quedar
 * inmortal e invisible: la revive una edición fresca del mismo registro
 * (supersedencia vía reutilización) o una acción explícita del usuario desde
 * el indicador de la barra (reintentar/descartar).
 */

export const matchesOwner = (
  ownerKey: string | null | undefined,
  taskOwnerKey?: string
): boolean => (ownerKey ? taskOwnerKey === ownerKey || !taskOwnerKey : !taskOwnerKey);

/**
 * Una edición fresca del mismo registro debe SUPERSEDER una tarea en
 * cuarentena, no convivir con ella: si solo PENDING fuera reutilizable, la
 * edición crearía una segunda tarea con la misma key y la adopción
 * autoritativa (que exige exactamente una tarea sin resolver) quedaría
 * bloqueada para siempre por la tarea envenenada. El caller de reutilización
 * escribe `clearSyncTaskRuntimeState()` (status→PENDING, errores limpios,
 * retryCount 0), así que la tarea revive con el payload nuevo. PROCESSING se
 * excluye: su lease protege el intento en vuelo.
 */
export const REUSABLE_TASK_STATES = new Set<SyncTask['status']>(['PENDING', 'FAILED', 'CONFLICT']);

const QUARANTINED_TASK_STATES = new Set<SyncTask['status']>(['FAILED', 'CONFLICT']);

/**
 * Whether a day write still holds the stored day's copy: until it is confirmed and leaves the
 * queue, retired by its owner as a backup, or released. A released one keeps only its own payload
 * for review: it never pins, absorbs or publishes the day.
 */
export const holdsDailyRecordProjection = (task: SyncTask, date: string): boolean =>
  task.type === 'UPDATE_DAILY_RECORD' &&
  task.key === `daily:${date}` &&
  !task.projectionReleased &&
  (task.status !== 'RETIRED' || task.retirement?.reason !== 'manual_discard');

/**
 * The day writes that hold the stored day, read in the caller's `rw` transaction over both tables.
 * A blocked write whose copy is already gone (a session closed by an older version) has no copy
 * left to keep: it is released here with its payload untouched, so the server's day can be read
 * and the next edit gets its own task. Any other write without its copy still fails closed.
 */
export const listDailyRecordProjectionHolders = async (
  date: string,
  // When supplied, this is the existence check already made in the same transaction.
  hasStoredDay?: boolean
): Promise<SyncTask[]> => {
  const holders = (
    await hospitalDB.syncQueue.where('key').equals(`daily:${date}`).toArray()
  ).filter(task => holdsDailyRecordProjection(task, date));
  if (
    !holders.length ||
    holders.some(
      task =>
        !QUARANTINED_TASK_STATES.has(task.status) ||
        (task.payload as { date?: unknown } | null | undefined)?.date !== date
    ) ||
    (hasStoredDay ?? Boolean(await hospitalDB.dailyRecords.get(date)))
  ) {
    return holders;
  }
  for (const task of holders) {
    await hospitalDB.syncQueue.update(task.id!, { projectionReleased: true });
  }
  return [];
};

export const findReusableSyncTask = async (
  type: SyncTask['type'],
  key: string,
  ownerKey?: string | null,
  author?: Pick<SyncTask, 'writerRole'>
): Promise<SyncTask | null> => {
  const rows = (await hospitalDB.syncQueue.where('key').equals(key).toArray()).filter(
    task => task.type === type && matchesOwner(ownerKey, task.ownerKey) && !task.projectionReleased
  );
  // Only the latest day write can absorb a fresh edit. Folding across a role change would
  // give the wrong author to part of the send, or reorder edits when a role changes back.
  if (type === 'UPDATE_DAILY_RECORD' && author) {
    const latest = rows.findLast(task => task.status !== 'RETIRED');
    return latest &&
      latest.writerRole === author.writerRole &&
      REUSABLE_TASK_STATES.has(latest.status)
      ? latest
      : null;
  }
  return rows.find(task => REUSABLE_TASK_STATES.has(task.status)) ?? null;
};

/**
 * Revive una tarea FAILED/CONFLICT como PENDING limpia. Es la única salida que reactiva trabajo de
 * la cola: `ownerKey` es el de quien inició la operación y solo se acepta si es quien esta pestaña
 * admite ahora (isAdmittedOwner) y no hay un cierre de sesión en curso; si no, la tarea queda tal cual.
 */
export const requeueQuarantinedTask = (
  taskId: number,
  ownerKey?: string | null
): Promise<boolean> =>
  hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    if (!isAdmittedOwner(ownerKey)) return false;
    const task = await hospitalDB.syncQueue.get(taskId);
    if (
      // Asked again after the read: a logout or another person may have begun meanwhile.
      !isAdmittedOwner(ownerKey) ||
      !task ||
      !matchesOwner(ownerKey, task.ownerKey) ||
      !QUARANTINED_TASK_STATES.has(task.status) ||
      requiresDailyRecordBaseReview(task) ||
      // Its edits are no longer on the stored day: only a review and retirement with backup remain.
      task.projectionReleased
    ) {
      return false;
    }
    await hospitalDB.syncQueue.update(taskId, {
      retryCount: 0,
      ...clearSyncTaskRuntimeState(),
    });
    return true;
  });

/**
 * Elimina una tarea FAILED/CONFLICT; nunca toca tareas activas (acción explícita del usuario). Como
 * el reintento, solo vale para tareas de quien esta pestaña admite ahora y nunca durante un cierre.
 */
export const discardQuarantinedTask = (
  taskId: number,
  ownerKey?: string | null
): Promise<boolean> =>
  hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
    if (!isAdmittedOwner(ownerKey)) return false;
    const task = await hospitalDB.syncQueue.get(taskId);
    if (
      !isAdmittedOwner(ownerKey) ||
      !task ||
      !matchesOwner(ownerKey, task.ownerKey) ||
      !QUARANTINED_TASK_STATES.has(task.status)
    ) {
      return false;
    }
    await hospitalDB.syncQueue.delete(taskId);
    return true;
  });

/**
 * SAVE-04 after the window: this person's census day sends the server refused once the nurse window
 * of their day had closed never reach it. Each one is released as logout releases it
 * (`projectionReleased`, already read by every version) and nothing else changes: the task keeps
 * its payload, for its author to discard, and the stored day is not written here.
 * The `release` notice drops the send's unconfirmed overlay and has the census read the day again;
 * that read decides what is shown (`composeServerDayWithPending`), where a released send adds
 * nothing. Run after every queue pass, so a refusal judged while this computer's clock was behind
 * is released once the clock is right.
 * `mayRelease` checks the session and its role only when there is something to release.
 */
export const releaseClosedWindowRefusals = async (
  ownerKey: string,
  now: number,
  mayRelease: () => Promise<boolean>
): Promise<string[]> => {
  const candidates = (
    await hospitalDB.syncQueue.where('[ownerKey+status]').equals([ownerKey, 'FAILED']).toArray()
  ).filter(task => !task.projectionReleased && isClosedNurseWindowRefusal(task, now));
  if (!candidates.length || !(await mayRelease())) return [];
  const released: string[] = [];
  for (const candidate of candidates) {
    if (candidate.id === undefined) continue;
    const task = await hospitalDB.transaction('rw', hospitalDB.syncQueue, async () => {
      const current = await hospitalDB.syncQueue.get(candidate.id!);
      if (
        !current ||
        current.ownerKey !== ownerKey ||
        current.projectionReleased ||
        !isClosedNurseWindowRefusal(current, now)
      )
        return null;
      await hospitalDB.syncQueue.update(candidate.id!, { projectionReleased: true });
      return current;
    });
    const date = (task?.payload as { date?: unknown } | null | undefined)?.date;
    if (!task || typeof date !== 'string') continue;
    released.push(date);
    dispatchDailyRecordStoreChanged({
      operation: 'release',
      dates: [date],
      paths: (task.syncContract?.changedPaths ?? []).filter(path => path !== '*'),
    });
  }
  return released;
};

/** Maximum lifetime for sync tasks retained across logout on shared computers (72 hours). */
export const RETAINED_SYNC_QUEUE_TTL_MS = 72 * 60 * 60 * 1000;

const isRetainedClosedSessionTask = (task: SyncTask): boolean =>
  task.lastErrorCode === 'session_owner_logged_out' ||
  task.projectionReleased === true ||
  typeof task.retainedAt === 'number';

const resolveRetainedSince = (task: SyncTask): number | null => {
  if (typeof task.retainedAt === 'number') return task.retainedAt;
  if (isRetainedClosedSessionTask(task) && typeof task.lastErrorAt === 'number') {
    return task.lastErrorAt;
  }
  if (
    (task.status === 'FAILED' || task.status === 'CONFLICT') &&
    typeof task.lastErrorAt === 'number'
  ) {
    return task.lastErrorAt;
  }
  return null;
};

export const isExpiredRetainedSyncTask = (task: SyncTask, now: number): boolean => {
  const retainedSince = resolveRetainedSince(task);
  return retainedSince !== null && now - retainedSince >= RETAINED_SYNC_QUEUE_TTL_MS;
};

/** Deletes expired retained tasks inside an active Dexie `rw` transaction on `syncQueue`. */
export const deleteExpiredRetainedSyncTasksInTx = async (now = Date.now()): Promise<number> => {
  let purged = 0;
  for (const task of await hospitalDB.syncQueue.toArray()) {
    if (task.id === undefined) continue;
    if (isExpiredRetainedSyncTask(task, now)) {
      await hospitalDB.syncQueue.delete(task.id);
      purged += 1;
    }
  }
  return purged;
};

/** Purges retained closed-session tasks that exceeded the 72 h shared-computer TTL. */
export const purgeExpiredRetainedSyncQueueTasks = (now = Date.now()): Promise<number> =>
  hospitalDB.transaction('rw', hospitalDB.syncQueue, () => deleteExpiredRetainedSyncTasksInTx(now));
