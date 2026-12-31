import { CUDYR_MIN_HOSPITALIZATION_MS } from '@/domain/cudyr/cudyrEligibility';
import type {
  CudyrReportDataset,
  CudyrReportMovement,
  CudyrReportRow,
} from '@/types/domain/cudyrReport';
import { cudyrReferenceInstant } from '@/domain/cudyr/cudyrDailyPlacement';
import { resolveCudyrPendingStatus } from '@/domain/cudyr/cudyrPending';
import { reconcileCudyrDischarge } from './cudyrReportReconciliation';

/** Fill only bounded gaps of the same episode/bed. Never copy scores or manual exclusions.
 * Admission alone does not prove continued presence; two census observations are required.
 * A missing day's population remains unapproved until documentary census reconciliation.
 * R6-04: When anchors come from frozen `conforme` days whose live dailyRecords gained a movement
 * (e.g. an earlier discharge), evaluate departure status using those live movements without
 * mutating the frozen anchor rows themselves.
 */
export const applyCudyrCensusContinuity = (
  data: CudyrReportDataset,
  reconstructedDates: ReadonlySet<string> = new Set(),
  liveMovements: readonly CudyrReportMovement[] = [],
  liveMovementDates?: ReadonlySet<string>
): CudyrReportDataset => {
  const rows = [...data.rows];
  const cutoffs = new Map<string, string | null>();
  const liveMovementsByEpisode = new Map<string, CudyrReportMovement[]>();
  for (const movement of liveMovements) {
    if (!movement.clinicalEpisodeId) continue;
    const list = liveMovementsByEpisode.get(movement.clinicalEpisodeId) || [];
    list.push(movement);
    liveMovementsByEpisode.set(movement.clinicalEpisodeId, list);
  }
  const effectiveAnchor = (row: CudyrReportRow): CudyrReportRow => {
    const hasLiveDates = Boolean(liveMovementDates && liveMovementDates.size > 0);
    const liveMoves = liveMovementsByEpisode.get(row.clinicalEpisodeId) || [];
    if (!liveMoves.length && !hasLiveDates) return row;
    const kept = hasLiveDates
      ? row.movements.filter(m => !liveMovementDates!.has(m.censusDate))
      : row.movements;
    const mergedMap = new Map<string, CudyrReportMovement>();
    for (const m of [...kept, ...liveMoves]) {
      mergedMap.set(`${m.censusDate}:${m.section}:${m.id || ''}:${m.date}:${m.time}`, m);
    }
    const mergedMovements = [...mergedMap.values()];
    if (
      mergedMovements.length === row.movements.length &&
      mergedMovements.every((m, idx) => m === row.movements[idx])
    ) {
      return row;
    }
    return reconcileCudyrDischarge({
      ...row,
      movements: mergedMovements,
      resolvedSystemDeparture: false,
      eligibility:
        row.eligibility === 'por_revisar' &&
        /egreso|falta hora para resolver el día/i.test(row.eligibilityReason || '')
          ? 'elegible'
          : row.eligibility,
    });
  };
  const episodes = new Map<string, typeof rows>();
  for (const row of data.rows) {
    if (!row.clinicalEpisodeId || row.contextSource === 'eloisa_monthly_report') continue;
    episodes.set(row.clinicalEpisodeId, [...(episodes.get(row.clinicalEpisodeId) || []), row]);
  }
  for (const [episode, own] of episodes) {
    const sorted = [...own].sort((a, b) => a.date.localeCompare(b.date));
    for (let i = 1; i < sorted.length; i++) {
      const before = sorted[i - 1],
        after = sorted[i];
      if (!before || !after) continue;
      const effBefore = effectiveAnchor(before);
      const effAfter = effectiveAnchor(after);
      const gap = (Date.parse(after.date) - Date.parse(before.date)) / 86400000;
      if (
        gap < 2 ||
        gap > 7 ||
        effBefore.resolvedSystemDeparture ||
        effAfter.resolvedSystemDeparture ||
        before.exclusion ||
        after.exclusion ||
        effBefore.eligibility === 'por_revisar' ||
        effAfter.eligibility === 'por_revisar' ||
        before.correction?.actualDischarge ||
        after.correction?.actualDischarge ||
        before.admissionEvidenceConflict ||
        after.admissionEvidenceConflict ||
        before.rut !== after.rut ||
        before.bedId.replace(/\s/g, '').toUpperCase() !==
          after.bedId.replace(/\s/g, '').toUpperCase() ||
        before.modality !== after.modality ||
        before.group !== after.group ||
        before.modality !== 'hospitalizacion' ||
        !before.hospitalStayAdmissionAt ||
        before.hospitalStayAdmissionAt !== after.hospitalStayAdmissionAt
      )
        continue;
      for (let offset = 1; offset < gap; offset++) {
        const date = new Date(Date.parse(before.date) + offset * 86400000)
          .toISOString()
          // clinical-clock-allow instant-calendar-slice: before.date is a census calendar key; whole-day UTC arithmetic fills calendar gaps.
          .slice(0, 10);
        if (
          (!reconstructedDates.has(date) &&
            data.coverage.find(day => day.date === date)?.state !== 'sin_censo') ||
          date < data.from ||
          date > data.to ||
          rows.some(r => r.date === date && r.clinicalEpisodeId === episode) ||
          resolveCudyrPendingStatus(date, new Date(data.generatedAt)).phase !== 'overdue' ||
          data.exclusions?.some(e => e.date === date && e.clinicalEpisodeId === episode)
        )
          continue;
        if (!cutoffs.has(date)) cutoffs.set(date, cudyrReferenceInstant(date));
        const referenceAt = cutoffs.get(date);
        if (
          !referenceAt ||
          Date.parse(referenceAt) - Date.parse(before.hospitalStayAdmissionAt) <
            CUDYR_MIN_HOSPITALIZATION_MS
        )
          continue;
        rows.push({
          ...before,
          key: `${date}:${episode}:continuity`,
          date,
          authorityDate: before.date,
          contextSource: 'hhr_census_continuity',
          referenceAt,
          eligibility: 'elegible',
          eligibilityReason:
            'Estadía continua respaldada por censos anteriores y posteriores del mismo episodio y cama.',
          evaluation: null,
          evaluationCount: 0,
          evaluationCapturedAt: undefined,
          monthlyEvidence: undefined,
          verifiedContext: undefined,
          exclusion: undefined,
          cudyrStatus: 'sin_captura',
          captureId: '',
          captureActor: '',
          sourceRunId: '',
          lastCaptureAt: '',
          lastPersistedAt: '',
          dailyCudyrSavedAt: '',
          dailyCudyrSavedBy: '',
          movements: [],
          resolvedSystemDeparture: false,
          applicationPending: false,
          warnings: [
            `Contexto recuperado entre los censos ${before.date} y ${after.date}; no se copia el CUDYR.`,
          ],
        });
      }
    }
  }
  return { ...data, rows };
};
