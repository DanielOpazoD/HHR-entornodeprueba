import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import { syncIncidenceCounts } from './rayenRecoveryCases';

export async function recurringIssues(
  day: string,
  history: RayenSyncEvent[],
  read: (date: string) => Promise<RayenSyncEvent[] | undefined>,
  check: () => void
) {
  const stats = new Map<string, { cause: string; count: number; days: number; last: string }>();
  let days = 0,
    attempts = 0,
    unavailable = 0;
  for (let offset = 0; offset < 7; offset++) {
    check();
    let events: RayenSyncEvent[] | undefined;
    try {
      events = offset === 0 ? history : await read(addCalendarDays(day, -offset));
    } catch {
      unavailable++;
      continue;
    }
    check();
    if (!events?.length) continue;
    days++;
    const unique = [...new Map(events.map(e => [e.id, e])).values()];
    attempts += unique.length;
    for (const event of syncIncidenceCounts(unique)) {
      const entry = stats.get(event.cause) ?? { ...event, count: 0, days: 0 };
      entry.days++;
      entry.count += event.count;
      if (entry.last < event.last) entry.last = event.last;
      stats.set(event.cause, entry);
    }
  }
  check();
  return {
    days,
    attempts,
    unavailable,
    rows: [...stats.values()].sort((a, b) => b.days - a.days || b.count - a.count),
  };
}
