import { useEffect, useState } from 'react';
import type { SyncQueueTelemetry } from '@/services/storage/sync';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { DAILY_RECORD_STORE_CHANGED_EVENT } from '@/services/storage/indexeddb/indexedDbRecordEvents';

export interface SyncQueueAlertCounts {
  failed: number;
  conflict: number;
}

// A store notification is shared by all listeners. Never reuse a snapshot across events or users.
interface QueueReads {
  isCurrent: () => boolean;
  telemetry?: Promise<SyncQueueTelemetry>;
  alerts?: Promise<SyncQueueAlertCounts>;
}
const eventReads = new WeakMap<Event, QueueReads>();

function readsFor(event: Event) {
  const existing = eventReads.get(event);
  if (existing?.isCurrent()) return existing;
  const reads: QueueReads = { isCurrent: sessionEpochGuard() };
  eventReads.set(event, reads);
  return reads;
}

export const readQueueOnce = (event: Event | undefined, load: () => Promise<SyncQueueTelemetry>) =>
  event ? (readsFor(event).telemetry ??= load()) : load();

// Mounts within one render turn share the same read, never a cached result.
let mounting: Event | undefined;
export function queueMountEvent() {
  if (!mounting) {
    mounting = new Event('mount');
    void Promise.resolve().then(() => {
      mounting = undefined;
    });
  }
  return mounting;
}

type Poll = (event: Event) => void;
const polls = new Map<Poll, number>();
let timer: ReturnType<typeof setInterval> | undefined;
let period = Infinity;
function schedulePoll() {
  const next = Math.min(...polls.values());
  if (next === period) return;
  clearInterval(timer);
  period = next;
  if (polls.size)
    timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const event = new Event('poll');
      polls.forEach((_, poll) => poll(event));
    }, period);
}

export function subscribeQueuePoll(poll: Poll, ms: number) {
  polls.set(poll, ms);
  schedulePoll();
  return () => {
    polls.delete(poll);
    schedulePoll();
  };
}

const EMPTY_COUNTS: SyncQueueAlertCounts = { failed: 0, conflict: 0 };
// Alerts refresh immediately on store (including other tabs) and visibility events; polling is only a safety net.
const POLL_INTERVAL_MS = 30_000;

export const useSyncQueueAlertCounts = (enabled = true): SyncQueueAlertCounts => {
  const epoch = useSessionEpoch();
  const [snapshot, setSnapshot] = useState({ epoch, counts: EMPTY_COUNTS });

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') return;

    let cancelled = false;
    let inFlight = false;
    let pending: Event | undefined;
    const current = sessionEpochGuard(epoch);

    const refresh = async (event: Event) => {
      if (cancelled || !current() || document.visibilityState === 'hidden') return;
      // A notification during the indexed read may describe a newer commit.
      if (inFlight) {
        pending = event;
        return;
      }
      inFlight = true;
      try {
        const { getSyncQueueAlertCounts } = await import('@/services/storage/sync');
        if (cancelled || !current()) return;
        // Let monitor listeners start their detailed read before falling back to counts.
        const reads = readsFor(event);
        const stats = await reads.telemetry?.catch(() => null);
        if (cancelled || !current()) return;
        const counts =
          stats?.readState === 'ok'
            ? { failed: stats.failed, conflict: stats.conflict }
            : await (reads.alerts ??= getSyncQueueAlertCounts());
        if (cancelled || !current()) return;
        setSnapshot(prev =>
          prev.epoch === epoch &&
          prev.counts.failed === counts.failed &&
          prev.counts.conflict === counts.conflict
            ? prev
            : { epoch, counts }
        );
      } catch {
        // Best-effort read; never interrupt clinical UI.
      } finally {
        inFlight = false;
        if (pending) {
          const latest = pending;
          pending = undefined;
          void refresh(latest);
        }
      }
    };

    const requestRefresh = (event: Event) => void refresh(event);
    requestRefresh(queueMountEvent());
    window.addEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, requestRefresh);
    document.addEventListener('visibilitychange', requestRefresh);
    const unsubscribe = subscribeQueuePoll(event => {
      if (!inFlight) requestRefresh(event);
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.removeEventListener(DAILY_RECORD_STORE_CHANGED_EVENT, requestRefresh);
      document.removeEventListener('visibilitychange', requestRefresh);
      unsubscribe();
    };
  }, [enabled, epoch]);

  return enabled && snapshot.epoch === epoch ? snapshot.counts : EMPTY_COUNTS;
};
