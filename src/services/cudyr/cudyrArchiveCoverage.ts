import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';
import { getNextDay } from '@/utils/clinicalDayUtils';
import type { CudyrCaptureReceipt } from '@/types/domain/cudyrCapture';
import type { CudyrReportDataset, CudyrReportRow } from '@/types/domain/cudyrReport';

const ISO_DAY_IN_ISSUE = /\b(20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))\b/g;

const issueAppliesToDate = (
  issue: string,
  date: string,
  validDates: ReadonlySet<string>
): boolean => {
  let matchedAny = false;
  let matchedTarget = false;
  for (const match of issue.matchAll(ISO_DAY_IN_ISSUE)) {
    const candidate = match[1];
    if (!candidate || !validDates.has(candidate)) continue;
    matchedAny = true;
    if (candidate === date) matchedTarget = true;
  }
  // Global issues (without a date in range) apply to every day; day-scoped issues only to their day.
  return matchedAny ? matchedTarget : true;
};

export function groupBy<T>(values: T[], key: (value: T) => string) {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value);
    const group = groups.get(id);
    if (group) group.push(value);
    else groups.set(id, [value]);
  }
  return groups;
}

// Index once per report, never across users, revisions or source reads.
export function createCudyrCaptureCheck(captures: CudyrCaptureReceipt[], now: Date) {
  const byEpisode = groupBy(captures, item => item.capture.clinicalEpisodeId);
  return (row: CudyrReportRow, closedAt?: number) => {
    if (row.cudyrStatus === 'por_revisar') return false;
    if (row.monthlyEvidence?.state === 'conflict') return false;
    if (row.monthlyEvidence && ['found', 'absent'].includes(row.monthlyEvidence.state)) return true;
    if (!row.clinicalEpisodeId || row.cudyrStatus === 'guardado_pendiente') return false;
    const cutoff = closedAt ?? cudyrApplicationClosesAt(row.date);
    const receivedAfterClose = (value: string) => {
      const time = Date.parse(value);
      return time >= cutoff && time <= now.getTime();
    };
    const own = byEpisode.get(row.clinicalEpisodeId);
    if (!own) return false;
    const date = row.date;
    let nextDay: string | undefined;
    return own.some(receipt => {
      const c = receipt.capture;
      // Check all parts together, including the candidate receipt itself.
      if (!Number.isInteger(c.totalParts) || c.totalParts < 1) return false;
      if (
        !row.evaluation &&
        receipt.censusDate !== date &&
        receipt.censusDate !== (nextDay ??= getNextDay(date))
      )
        return false;
      const parts = own.filter(
        item => item.capture.id === c.id && item.censusDate === receipt.censusDate
      );
      if (
        parts.some(
          item =>
            item.capture.totalParts !== c.totalParts ||
            item.capture.totalEvaluations !== c.totalEvaluations ||
            !Number.isInteger(item.capture.part) ||
            item.capture.part < 0 ||
            item.capture.part >= c.totalParts ||
            item.capture.status !== 'observed' ||
            item.capture.metadataStatus !== 'complete' ||
            !receivedAfterClose(item.capture.observedAt) ||
            !receivedAfterClose(item.receivedAt)
        ) ||
        new Set(parts.map(item => item.capture.part)).size !== c.totalParts
      )
        return false;
      const rawIds = parts.flatMap(item =>
        Array.isArray(item.observationIds) ? item.observationIds : []
      );
      if (rawIds.some(id => typeof id !== 'string' || !id.trim())) return false;
      const trimmed = rawIds.map(id => id.trim());
      const ids = new Set(trimmed);
      if (ids.size !== trimmed.length || ids.size !== c.totalEvaluations) return false;
      if (row.evaluation?.observationId) return ids.has(row.evaluation.observationId);
      // A legacy result alone is not proof that it reached the permanent archive.
      return !row.evaluation;
    });
  };
}

/**
 * R16-05: When a closed day stays `pending` because a structurally valid post-cutoff capture has
 * `observedAt` or `receivedAt` slightly ahead of the server clock, returns the earliest epoch ms
 * at which any pending row's future capture becomes valid (or `null` if none).
 */
export function nextFutureCaptureMaturationMs(
  date: string,
  rows: readonly CudyrReportRow[],
  captures: readonly CudyrCaptureReceipt[],
  now: Date
): number | null {
  const cutoff = cudyrApplicationClosesAt(date);
  const nowMs = now.getTime();
  if (nowMs < cutoff) return null;
  const complete = createCudyrCaptureCheck(captures as CudyrCaptureReceipt[], now);
  const byEpisode = groupBy(
    captures as CudyrCaptureReceipt[],
    item => item.capture.clinicalEpisodeId
  );
  const nextDay = getNextDay(date);
  let earliestFutureMs: number | null = null;

  for (const row of rows) {
    if (row.eligibility === 'no_elegible') continue;
    if (row.cudyrStatus === 'por_revisar' || row.cudyrStatus === 'guardado_pendiente') continue;
    if (
      row.monthlyEvidence &&
      ['conflict', 'found', 'absent'].includes(row.monthlyEvidence.state)
    ) {
      continue;
    }
    if (!row.clinicalEpisodeId || complete(row, cutoff)) continue;
    const own = byEpisode.get(row.clinicalEpisodeId);
    if (!own?.length) continue;

    const seenGroups = new Set<string>();
    for (const receipt of own) {
      const c = receipt.capture;
      if (!Number.isInteger(c.totalParts) || c.totalParts < 1) continue;
      if (!row.evaluation && receipt.censusDate !== date && receipt.censusDate !== nextDay) {
        continue;
      }
      const groupKey = `${c.id}\0${receipt.censusDate}`;
      if (seenGroups.has(groupKey)) continue;
      seenGroups.add(groupKey);

      const parts = own.filter(
        item => item.capture.id === c.id && item.censusDate === receipt.censusDate
      );
      if (
        parts.some(
          item =>
            item.capture.totalParts !== c.totalParts ||
            item.capture.totalEvaluations !== c.totalEvaluations ||
            !Number.isInteger(item.capture.part) ||
            item.capture.part < 0 ||
            item.capture.part >= c.totalParts ||
            item.capture.status !== 'observed' ||
            item.capture.metadataStatus !== 'complete'
        ) ||
        new Set(parts.map(item => item.capture.part)).size !== c.totalParts
      ) {
        continue;
      }
      let groupReadyMs = 0;
      let validTimes = true;
      for (const item of parts) {
        const obsMs = Date.parse(item.capture.observedAt);
        const recMs = Date.parse(item.receivedAt);
        if (
          !Number.isFinite(obsMs) ||
          !Number.isFinite(recMs) ||
          obsMs < cutoff ||
          recMs < cutoff
        ) {
          validTimes = false;
          break;
        }
        if (obsMs > groupReadyMs) groupReadyMs = obsMs;
        if (recMs > groupReadyMs) groupReadyMs = recMs;
      }
      if (!validTimes || groupReadyMs <= nowMs) continue;

      const rawIds = parts.flatMap(item =>
        Array.isArray(item.observationIds) ? item.observationIds : []
      );
      if (rawIds.some(id => typeof id !== 'string' || !id.trim())) continue;
      const trimmed = rawIds.map(id => id.trim());
      const ids = new Set(trimmed);
      if (ids.size !== trimmed.length || ids.size !== c.totalEvaluations) continue;
      const matchesRow = row.evaluation?.observationId
        ? ids.has(row.evaluation.observationId)
        : !row.evaluation;
      if (!matchesRow) continue;

      if (earliestFutureMs === null || groupReadyMs < earliestFutureMs) {
        earliestFutureMs = groupReadyMs;
      }
    }
  }
  return earliestFutureMs;
}

export interface CudyrArchiveDay {
  date: string;
  state: 'complete' | 'pending' | 'open';
  reason: string;
  censusState?: 'pending' | 'verified' | 'mismatch';
}
/** Conservative evidence of archival coverage, distinct from CUDYR compliance. No source reads. */
export const cudyrArchiveCoverage = (
  data: CudyrReportDataset,
  now = new Date()
): CudyrArchiveDay[] => {
  const days: string[] = [];
  for (let day = data.from; day <= data.to && days.length < 32; day = getNextDay(day))
    days.push(day);
  const validDates = new Set(days);
  const hasIssueForDate = (date: string) =>
    data.issues.some(issue => issueAppliesToDate(issue, date, validDates));

  if (data.archivedCoverage?.length) {
    const byDate = new Map(data.archivedCoverage.map(item => [item.date, item]));
    const savedDays: CudyrArchiveDay[] = [];
    for (const day of days) {
      const saved = byDate.get(day);
      if (saved) {
        savedDays.push({
          ...saved,
          ...(hasIssueForDate(day) && saved.state !== 'open'
            ? { state: 'pending' as const, reason: 'Lectura del archivo incompleta.' }
            : {}),
        });
      }
    }
    if (savedDays.length > 0) return savedDays;
  }
  const complete = createCudyrCaptureCheck(data.captures ?? [], now);
  const rowsByDate = groupBy(
    data.rows.filter(row => row.eligibility !== 'no_elegible'),
    row => row.date
  );
  return days.map(date => {
    const day = data.coverage.find(item => item.date === date);
    const cutoff = cudyrApplicationClosesAt(date);
    const result = (state: CudyrArchiveDay['state'], reason: string) => ({
      date,
      state,
      reason,
      censusState: day?.censusVerification?.state,
    });
    if (!(now.getTime() >= cutoff))
      return result('open', 'Ventana abierta hasta las 11:59 del día siguiente.');
    if (!day || day.state !== 'disponible')
      return result(
        'pending',
        day?.state === 'error' ? 'No se pudo leer el censo.' : 'Sin censo guardado.'
      );
    if (hasIssueForDate(date)) return result('pending', 'Lectura del archivo incompleta.');

    // Capture verification is independent of the time of the census sync and of eligibility review.
    const relevant = rowsByDate.get(date) ?? [];
    const pending = relevant.filter(row => !complete(row, cutoff)).length;
    return pending
      ? result('pending', `${pending} casos con consulta de Eloísa pendiente o incompleta.`)
      : result(
          'complete',
          relevant.length
            ? 'CUDYR comprobados en Eloísa; resultados y ausencias incorporados.'
            : 'Censo disponible; sin pacientes que requieran CUDYR.'
        );
  });
};
