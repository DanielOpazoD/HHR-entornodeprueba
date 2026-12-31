import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';
import { getNextDay } from '@/utils/clinicalDayUtils';
import type { CudyrCaptureReceipt } from '@/types/domain/cudyrCapture';
import type { CudyrReportDataset, CudyrReportRow } from '@/types/domain/cudyrReport';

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
      const ids = new Set(parts.flatMap(item => item.observationIds));
      if (ids.size !== c.totalEvaluations) return false;
      if (row.evaluation?.observationId) return ids.has(row.evaluation.observationId);
      // A legacy result alone is not proof that it reached the permanent archive.
      return !row.evaluation;
    });
  };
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
    if (data.issues.length) return result('pending', 'Lectura del archivo incompleta.');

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
