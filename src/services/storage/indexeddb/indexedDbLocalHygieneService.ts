import { addCalendarDays, isCalendarDate } from '@/utils/clinicalDateUtils';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { PENDING_DAILY_RECORD_PATCH_STORAGE_KEY } from '@/shared/storage/pendingDailyRecordPatchKey';
import { ensureDbReady, hospitalDB as db, isDatabaseInFallbackMode } from './indexedDbCore';
import type { SyncTask } from '../syncQueueTypes';

export const LOCAL_DAILY_RECORD_RETENTION_DAYS = 120;
export const LOCAL_DAILY_RECORD_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY = 'hhr_daily_records_prune_last_run_v1';

const PENDING_PATCH_STORAGE_KEY = PENDING_DAILY_RECORD_PATCH_STORAGE_KEY;

const extractCalendarDates = (value: unknown): string[] => {
  if (typeof value !== 'string') {
    return [];
  }
  const trimmed = value.trim();
  if (isCalendarDate(trimmed)) {
    return [trimmed];
  }
  return trimmed.split(/[^0-9-]+/).filter(token => token.length === 10 && isCalendarDate(token));
};

const collectProtectedDatesFromSyncTasks = (tasks: readonly SyncTask[]): Set<string> => {
  const protectedDates = new Set<string>();
  for (const task of tasks) {
    for (const date of extractCalendarDates(task.key)) {
      protectedDates.add(date);
    }
    const payloadDate = (task.payload as { date?: unknown } | undefined)?.date;
    for (const date of extractCalendarDates(payloadDate)) {
      protectedDates.add(date);
    }
  }
  return protectedDates;
};

const collectProtectedDatesFromPendingPatches = (): Set<string> => {
  const protectedDates = new Set<string>();
  if (typeof window === 'undefined') {
    return protectedDates;
  }
  try {
    const raw = window.localStorage?.getItem(PENDING_PATCH_STORAGE_KEY);
    if (!raw) {
      return protectedDates;
    }
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const key of Object.keys(parsed as Record<string, unknown>)) {
        for (const date of extractCalendarDates(key)) {
          protectedDates.add(date);
        }
      }
    }
  } catch {
    // Best-effort guard; ignore malformed or inaccessible storage.
  }
  return protectedDates;
};

const readLastPruneTimestamp = ():
  { status: 'ok'; value: number | null } | { status: 'unavailable' } => {
  if (typeof window === 'undefined') return { status: 'unavailable' };
  try {
    const raw = window.localStorage?.getItem(LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY);
    if (!raw) return { status: 'ok', value: null };
    const parsed = Number(raw);
    return { status: 'ok', value: Number.isFinite(parsed) ? parsed : null };
  } catch {
    return { status: 'unavailable' };
  }
};

const writeLastPruneTimestamp = (timestampMs: number): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage?.setItem(LOCAL_DAILY_RECORD_PRUNE_LAST_RUN_KEY, String(timestampMs));
  } catch {
    // Non-critical marker.
  }
};

export interface PruneOldLocalDailyRecordsOptions {
  activeDate?: string;
  retentionDays?: number;
  todayIso?: string;
  nowMs?: number;
  force?: boolean;
}

/**
 * Silently removes synced local `dailyRecords` older than `retentionDays` from
 * `HangaRoaDB` so long-lived clinical workstations keep month scans fast.
 *
 * Clinical safety invariants:
 * - Never deletes any date present in `syncQueue` (pending, retrying or held).
 * - Never deletes any date referenced in `hhr_pending_daily_record_patches_v1`.
 * - Never deletes the currently open `activeDate`.
 * - Historical days remain transparently readable on demand from Firestore.
 */
export const pruneOldSyncedLocalDailyRecords = async (
  options: PruneOldLocalDailyRecordsOptions = {}
): Promise<number> => {
  const {
    activeDate,
    retentionDays = LOCAL_DAILY_RECORD_RETENTION_DAYS,
    todayIso = getTodayISO(),
    nowMs = Date.now(),
    force = false,
  } = options;

  if (!force) {
    const lastRun = readLastPruneTimestamp();
    if (
      lastRun.status === 'ok' &&
      lastRun.value !== null &&
      nowMs - lastRun.value < LOCAL_DAILY_RECORD_PRUNE_INTERVAL_MS
    ) {
      return 0;
    }
  }

  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      return 0;
    }

    const cutoffDate = addCalendarDays(todayIso, -Math.max(1, retentionDays));
    // Serialize with an edit that saves its day and enqueues its write together.
    const count = await db.transaction('rw', db.dailyRecords, db.syncQueue, async () => {
      const oldKeys = await db.dailyRecords
        .where('date')
        .between('0000-01-01', cutoffDate, true, false)
        .uniqueKeys();
      if (oldKeys.length === 0) return 0;

      const queueTasks = await db.syncQueue.toArray();
      const protectedDates = collectProtectedDatesFromSyncTasks(queueTasks);
      for (const pendingDate of collectProtectedDatesFromPendingPatches()) {
        protectedDates.add(pendingDate);
      }
      if (activeDate) {
        protectedDates.add(activeDate);
      }

      const prunableDates = oldKeys.filter(
        (date): date is string => typeof date === 'string' && !protectedDates.has(date)
      );
      await db.dailyRecords.bulkDelete(prunableDates);
      return prunableDates.length;
    });
    writeLastPruneTimestamp(nowMs);
    return count;
  } catch {
    return 0;
  }
};

export const runPostStartupLocalStorageHygiene = async (options?: {
  activeDate?: string;
}): Promise<void> => {
  await pruneOldSyncedLocalDailyRecords({ activeDate: options?.activeDate });
};
