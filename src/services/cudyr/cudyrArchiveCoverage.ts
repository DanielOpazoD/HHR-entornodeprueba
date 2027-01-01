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

interface PrevalidatedCaptureGroup {
  censusDate: string;
  minTimeMs: number;
  maxTimeMs: number;
  observationIds: ReadonlySet<string>;
}

const buildPrevalidatedCaptureGroupsByEpisode = (
  captures: readonly CudyrCaptureReceipt[]
): Map<string, PrevalidatedCaptureGroup[]> => {
  const byEpisode = groupBy(
    captures as CudyrCaptureReceipt[],
    item => item.capture.clinicalEpisodeId
  );
  const groupsByEpisode = new Map<string, PrevalidatedCaptureGroup[]>();

  for (const [episodeId, own] of byEpisode) {
    const rawGroups = new Map<string, CudyrCaptureReceipt[]>();
    for (const receipt of own) {
      const key = `${receipt.capture.id}\0${receipt.censusDate}`;
      const list = rawGroups.get(key);
      if (list) list.push(receipt);
      else rawGroups.set(key, [receipt]);
    }

    const validGroups: PrevalidatedCaptureGroup[] = [];
    for (const parts of rawGroups.values()) {
      const first = parts[0];
      if (!first) continue;
      const c = first.capture;
      if (!Number.isInteger(c.totalParts) || c.totalParts < 1) continue;
      const seenParts = new Set<number>();
      let valid = true;
      let minTimeMs = Infinity;
      let maxTimeMs = -Infinity;
      const ids = new Set<string>();
      let rawIdCount = 0;

      for (const item of parts) {
        const ic = item.capture;
        if (
          ic.totalParts !== c.totalParts ||
          ic.totalEvaluations !== c.totalEvaluations ||
          !Number.isInteger(ic.part) ||
          ic.part < 0 ||
          ic.part >= c.totalParts ||
          ic.status !== 'observed' ||
          ic.metadataStatus !== 'complete'
        ) {
          valid = false;
          break;
        }
        seenParts.add(ic.part);
        const obsMs = Date.parse(ic.observedAt);
        const recMs = Date.parse(item.receivedAt);
        if (!Number.isFinite(obsMs) || !Number.isFinite(recMs)) {
          valid = false;
          break;
        }
        if (obsMs < minTimeMs) minTimeMs = obsMs;
        if (recMs < minTimeMs) minTimeMs = recMs;
        if (obsMs > maxTimeMs) maxTimeMs = obsMs;
        if (recMs > maxTimeMs) maxTimeMs = recMs;

        const obsIds = Array.isArray(item.observationIds) ? item.observationIds : [];
        for (const id of obsIds) {
          if (typeof id !== 'string' || !id.trim()) {
            valid = false;
            break;
          }
          rawIdCount += 1;
          ids.add(id.trim());
        }
        if (!valid) break;
      }

      if (!valid || seenParts.size !== c.totalParts) continue;
      if (ids.size !== rawIdCount || ids.size !== c.totalEvaluations) continue;
      validGroups.push({
        censusDate: first.censusDate,
        minTimeMs,
        maxTimeMs,
        observationIds: ids,
      });
    }

    if (validGroups.length > 0) groupsByEpisode.set(episodeId, validGroups);
  }
  return groupsByEpisode;
};

// Index once per report, never across users, revisions or source reads.
export function createCudyrCaptureCheck(captures: CudyrCaptureReceipt[], now: Date) {
  const groupsByEpisode = buildPrevalidatedCaptureGroupsByEpisode(captures);
  const nowMs = now.getTime();
  return (row: CudyrReportRow, closedAt?: number) => {
    if (row.cudyrStatus === 'por_revisar') return false;
    if (row.monthlyEvidence?.state === 'conflict') return false;
    if (row.monthlyEvidence && ['found', 'absent'].includes(row.monthlyEvidence.state)) return true;
    if (!row.clinicalEpisodeId || row.cudyrStatus === 'guardado_pendiente') return false;
    const cutoff = closedAt ?? cudyrApplicationClosesAt(row.date);
    const groups = groupsByEpisode.get(row.clinicalEpisodeId);
    if (!groups) return false;
    const date = row.date;
    let nextDay: string | undefined;
    const obsId = row.evaluation?.observationId;
    return groups.some(group => {
      if (
        !row.evaluation &&
        group.censusDate !== date &&
        group.censusDate !== (nextDay ??= getNextDay(date))
      ) {
        return false;
      }
      if (group.minTimeMs < cutoff || group.maxTimeMs > nowMs) return false;
      if (obsId) return group.observationIds.has(obsId);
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
  now: Date,
  precomputed?: {
    complete?: ReturnType<typeof createCudyrCaptureCheck>;
    groupsByEpisode?: Map<string, PrevalidatedCaptureGroup[]>;
  }
): number | null {
  const cutoff = cudyrApplicationClosesAt(date);
  const nowMs = now.getTime();
  if (nowMs < cutoff) return null;
  const groupsByEpisode =
    precomputed?.groupsByEpisode ?? buildPrevalidatedCaptureGroupsByEpisode(captures);
  const complete =
    precomputed?.complete ?? createCudyrCaptureCheck(captures as CudyrCaptureReceipt[], now);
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
    const groups = groupsByEpisode.get(row.clinicalEpisodeId);
    if (!groups?.length) continue;

    for (const group of groups) {
      if (!row.evaluation && group.censusDate !== date && group.censusDate !== nextDay) {
        continue;
      }
      if (group.minTimeMs < cutoff || group.maxTimeMs <= nowMs) continue;
      const matchesRow = row.evaluation?.observationId
        ? group.observationIds.has(row.evaluation.observationId)
        : !row.evaluation;
      if (!matchesRow) continue;

      if (earliestFutureMs === null || group.maxTimeMs < earliestFutureMs) {
        earliestFutureMs = group.maxTimeMs;
      }
    }
  }
  return earliestFutureMs;
}

export { buildPrevalidatedCaptureGroupsByEpisode };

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
