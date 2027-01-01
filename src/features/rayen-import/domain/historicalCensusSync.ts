import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { EgresoReportRow } from '../contracts/egresoReport';
import type { HistoricalSnapshotReconstruction } from '../workflow/historicalSnapshotReconstruction';
import { RayenPlanningStop } from './rayenPlanningStop';

/**
 * A past date is eligible for evidence-based reconstruction regardless of its age. Eligibility
 * to query is not proof of upstream retention, population completeness or a historical bed.
 */
export {
  clinicalCensusDayInRapaNui,
  resolveCensusSyncTarget,
  type CensusSyncTarget,
  type CensusSyncTargetKind,
} from '@/shared/census/censusSyncTarget';

const occupiedPatientCount = (record: DailyRecord): number =>
  Object.values(record.beds).reduce((count, bed) => {
    const primary = bed.patientName?.trim() ? 1 : 0;
    const crib = bed.clinicalCrib?.patientName?.trim() ? 1 : 0;
    return count + primary + crib;
  }, 0);

/** An empty historical query cannot establish an empty population or confirm a blank bootstrap. */
export const assertHistoricalCensusHasEvidence = (
  record: DailyRecord,
  reconstruction: HistoricalSnapshotReconstruction,
  rows: readonly EgresoReportRow[]
): void => {
  const localContent =
    occupiedPatientCount(record) > 0 ||
    [record.discharges, record.transfers, record.cma].some(entries => entries?.length);
  const verifiedDayMovement = rows.some(
    row =>
      row.exactEpisodeVerification === 'verified' &&
      row.correctedDay === record.date &&
      /^\d+$/.test(row.encounterId ?? '')
  );
  if (
    localContent ||
    verifiedDayMovement ||
    reconstruction.snapshot.encounters.length ||
    reconstruction.conflicts.length
  )
    return;
  throw new RayenPlanningStop(
    'No hay evidencia suficiente en Eloísa para reconstruir este día. El censo no se confirmó como vacío.'
  );
};
