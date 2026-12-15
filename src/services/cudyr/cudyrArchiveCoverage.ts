import { cudyrApplicationClosesAt } from '@/domain/cudyr/cudyrPending';
import { getNextDay } from '@/utils/clinicalDayUtils';
import type { CudyrCaptureReceipt } from '@/types/domain/cudyrCapture';
import type { CudyrReportDataset, CudyrReportRow } from '@/types/domain/cudyrReport';

export const hasCompleteCudyrCapture = (
  row: CudyrReportRow,
  captures: CudyrCaptureReceipt[],
  now: Date,
  closedAt?: number
) => {
  if (row.monthlyEvidence?.state === 'conflict') return false;
  if (row.monthlyEvidence && ['found', 'absent'].includes(row.monthlyEvidence.state)) return true;
  if (!row.clinicalEpisodeId || row.cudyrStatus === 'guardado_pendiente') return false;
  const cutoff = closedAt ?? cudyrApplicationClosesAt(row.date);
  const receivedAfterClose = (value: string) => {
    const time = Date.parse(value);
    return time >= cutoff && time <= now.getTime();
  };
  const own = captures.filter(item => item.capture.clinicalEpisodeId === row.clinicalEpisodeId);
  return own.some(receipt => {
    const c = receipt.capture;
    // Check all parts together, including the candidate receipt itself.
    if (!Number.isInteger(c.totalParts) || c.totalParts < 1) return false;
    if (
      !row.evaluation &&
      receipt.censusDate !== row.date &&
      receipt.censusDate !== getNextDay(row.date)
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
  const byEpisode = new Map<string, CudyrCaptureReceipt[]>();
  for (const item of data.captures ?? []) {
    const episode = item.capture.clinicalEpisodeId;
    const own = byEpisode.get(episode);
    if (own) own.push(item);
    else byEpisode.set(episode, [item]);
  }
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
    const relevant = data.rows.filter(
      row => row.date === date && row.eligibility !== 'no_elegible'
    );
    const pending = relevant.filter(
      row => !hasCompleteCudyrCapture(row, byEpisode.get(row.clinicalEpisodeId) ?? [], now, cutoff)
    ).length;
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
