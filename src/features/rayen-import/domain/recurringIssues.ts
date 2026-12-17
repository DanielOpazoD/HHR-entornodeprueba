import type { DailyRecord } from '@/types/domain/dailyRecord';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import { reviewField } from './reviewReceipt';
import { syncIncidenceCounts } from './rayenRecoveryCases';

// The same confirmation can sign both beds or both a stay and a move. Count
// the action once, only on its original date, including corrected answers.
function reviewActivity(record: DailyRecord) {
  const actions = new Set<string>();
  const runs = new Set<string>();
  const closed = [
    ...(record.discharges ?? []),
    ...(record.transfers ?? []),
    ...(record.cma ?? []),
  ].flatMap(row => (!row.deletedAt && row.originalData ? [row.originalData] : []));
  for (const bed of [...Object.values(record.beds), ...closed]) {
    for (const patient of [bed, bed?.clinicalCrib]) {
      if (!patient?.clinicalEpisodeId) continue;
      for (const field of Object.values(reviewField)) {
        const review = patient[field];
        if (!review || review.episode !== patient.clinicalEpisodeId) continue;
        for (const answer of [review, ...(review.previous ?? [])]) {
          if (answer.day !== record.date) continue;
          actions.add(JSON.stringify([answer.actorId, answer.at]));
          if (answer.runId) runs.add(answer.runId);
        }
      }
    }
  }
  return { decisions: actions.size, runs };
}

export async function recurringIssues(
  day: string,
  read: (date: string) => Promise<DailyRecord | null | undefined>,
  check: () => void
) {
  const stats = new Map<string, { cause: string; count: number; days: number; last: string }>();
  let days = 0,
    attempts = 0,
    unavailable = 0,
    automatic = 0,
    decisions = 0,
    elapsed = 0,
    timed = 0;
  for (let offset = 0; offset < 7; offset++) {
    check();
    const date = addCalendarDays(day, -offset);
    let record: DailyRecord | null | undefined;
    try {
      record = await read(date);
    } catch {
      unavailable++;
      continue;
    }
    check();
    if (!record) continue;
    if (record.date !== date) {
      unavailable++;
      continue;
    }
    const activity = reviewActivity(record);
    decisions += activity.decisions;
    const events = record.rayenSyncHistory;
    if (!events?.length) continue;
    days++;
    const unique = [...new Map(events.map(e => [e.id, e])).values()];
    attempts += unique.length;
    for (const event of unique) {
      if (
        event.status === 'complete' &&
        event.policy?.mode === 'auto' &&
        !event.reviewRequirement &&
        !event.structuralReview?.movementChecks?.length &&
        !activity.runs.has(event.id)
      )
        automatic++;
      if (event.completedAt && event.status !== 'applied') {
        const duration = Date.parse(event.completedAt) - Date.parse(event.startedAt);
        if (Number.isFinite(duration) && duration >= 0) {
          elapsed += duration;
          timed++;
        }
      }
    }
    for (const event of syncIncidenceCounts(unique)) {
      const entry = stats.get(event.cause) ?? { ...event, count: 0, days: 0 };
      entry.days++;
      entry.count += event.count;
      if (entry.last < event.last) entry.last = event.last;
      stats.set(entry.cause, entry);
    }
  }
  check();
  return {
    days,
    attempts,
    unavailable,
    automatic,
    decisions,
    timed,
    averageSeconds: timed ? elapsed / timed / 1000 : null,
    rows: [...stats.values()].sort((a, b) => b.days - a.days || b.count - a.count),
  };
}
