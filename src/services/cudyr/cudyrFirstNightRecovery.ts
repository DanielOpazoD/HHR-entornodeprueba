import { CUDYR_MIN_HOSPITALIZATION_MS } from '@/domain/cudyr/cudyrEligibility';
import type { CudyrSupplementReport } from '@/types/domain/cudyrSupplement';
import { reconcileCudyrDischarge } from './cudyrReportReconciliation';
import type {
  CudyrReportDataset,
  CudyrReportMovement,
  CudyrReportRow,
} from '@/types/domain/cudyrReport';
import { createCudyrIdentityResolver } from './cudyrNameReconciliation';
import { isNewbornReportRow, type CudyrNeonatalContextMap } from './cudyrNeonatalIdentity';
import { getNextDay, resolveClinicalDayForDateTime } from '@/utils/clinicalDayUtils';
import { cudyrReferenceInstant } from '@/domain/cudyr/cudyrDailyPlacement';

/** A source-positive first night can be missing from HHR but present in the next census.
 * Use its documented first hospital admission; do not infer an older stay or a shared RN identity.
 * R7-02: When the next-day census anchor is frozen `conforme`, incorporate live movements from
 * `liveMovements`/`liveMovementDates` without mutating the frozen anchor row itself.
 */
export const applyCudyrFirstNightRecovery = (
  data: CudyrReportDataset,
  sources: CudyrSupplementReport[],
  neonatalContexts?: CudyrNeonatalContextMap,
  liveMovements: readonly CudyrReportMovement[] = [],
  liveMovementDates?: ReadonlySet<string>
): CudyrReportDataset => {
  const liveMovementsByEpisode = new Map<string, CudyrReportMovement[]>();
  for (const movement of liveMovements) {
    if (!movement.clinicalEpisodeId) continue;
    const list = liveMovementsByEpisode.get(movement.clinicalEpisodeId) || [];
    list.push(movement);
    liveMovementsByEpisode.set(movement.clinicalEpisodeId, list);
  }
  const isDischargeReviewReason = (reason?: string) =>
    /egreso|falta hora para resolver el día/i.test(reason || '');
  const effectiveAnchorMovements = (row: CudyrReportRow): CudyrReportMovement[] => {
    const hasLiveDates = Boolean(liveMovementDates && liveMovementDates.size > 0);
    const liveMoves = liveMovementsByEpisode.get(row.clinicalEpisodeId) || [];
    if (!liveMoves.length && !hasLiveDates) return row.movements;
    const kept = hasLiveDates
      ? row.movements.filter(m => !liveMovementDates!.has(m.censusDate))
      : row.movements;
    const mergedMap = new Map<string, CudyrReportMovement>();
    for (const m of [...kept, ...liveMoves]) {
      mergedMap.set(`${m.censusDate}:${m.section}:${m.id || ''}:${m.date}:${m.time}`, m);
    }
    const merged = [...mergedMap.values()];
    if (
      merged.length === row.movements.length &&
      merged.every((m, idx) => m === row.movements[idx])
    ) {
      return row.movements;
    }
    return merged;
  };
  const original = data.rows.filter(
    r => r.clinicalEpisodeId && r.contextSource !== 'eloisa_monthly_report'
  );
  const identity = createCudyrIdentityResolver(data, sources, neonatalContexts);
  const consumed = new Set<string>();
  const recovered = data.rows
    .filter(r => r.contextSource === 'eloisa_monthly_report')
    .flatMap(source => {
      if (
        source.monthlyEvidence?.state !== 'found' ||
        !source.rut.trim() ||
        data.rows.filter(
          row =>
            row.contextSource === 'eloisa_monthly_report' &&
            row.date === source.date &&
            identity(row.rut, row.patientName) === identity(source.rut, source.patientName)
        ).length !== 1
      )
        return [];
      const sourceIsNewborn = isNewbornReportRow(source, neonatalContexts);
      const own = original.filter(
        r =>
          isNewbornReportRow(r, neonatalContexts) === sourceIsNewborn &&
          identity(r.rut, r.patientName) === identity(source.rut, source.patientName)
      );
      const episodes = new Set(own.map(r => r.clinicalEpisodeId));
      const next = own.filter(r => r.date === getNextDay(source.date));
      if (episodes.size !== 1 || next.length !== 1 || own.some(r => r.date <= source.date))
        return [];
      const context = next[0];
      const contextMovements = context ? effectiveAnchorMovements(context) : [];
      const effectiveContext =
        context && contextMovements !== context.movements
          ? reconcileCudyrDischarge({
              ...context,
              movements: contextMovements,
              resolvedSystemDeparture: false,
              eligibility:
                context.eligibility === 'por_revisar' &&
                isDischargeReviewReason(context.eligibilityReason)
                  ? 'elegible'
                  : context.eligibility,
            })
          : context;
      if (
        !context ||
        !effectiveContext ||
        !context.hospitalAdmissionAt ||
        effectiveContext.eligibility === 'por_revisar' ||
        context.bedHistory?.some(
          movement =>
            movement.status !== 'anulada' &&
            (movement.status === 'contradictoria' ||
              movement.modality !== 'hospitalizacion' ||
              movement.bed.replace(/\s/g, '').toUpperCase() !==
                context.bedName.replace(/\s/g, '').toUpperCase())
        ) ||
        !context.hospitalStayAdmissionAt ||
        resolveClinicalDayForDateTime(context.admissionDate, context.admissionTime) !==
          source.date ||
        context.admissionEvidenceConflict ||
        context.exclusion ||
        context.modality !== 'hospitalizacion' ||
        context.group === 'sin_grupo' ||
        !source.evaluation ||
        !source.monthlyEvidence
      )
        return [];
      const referenceAt = cudyrReferenceInstant(source.date);
      if (!referenceAt) return [];
      const eligible =
        Date.parse(referenceAt) - Date.parse(context.hospitalStayAdmissionAt) >=
        CUDYR_MIN_HOSPITALIZATION_MS;
      const candidate: CudyrReportRow = {
        ...context,
        key: `${source.date}:${context.clinicalEpisodeId}:first-night`,
        date: source.date,
        contextSource: 'hhr_first_night_recovery',
        authorityDate: context.date,
        referenceAt,
        eligibility: eligible ? ('elegible' as const) : ('no_elegible' as const),
        eligibilityReason: eligible
          ? 'Ingreso hospitalario documentado antes de las 17:00; primer turno recuperado.'
          : 'Hospitalización menor de 8 horas al corte de 01:00 del día siguiente.',
        evaluation: source.evaluation,
        evaluationCount: source.evaluationCount,
        evaluationCapturedAt: source.evaluationCapturedAt,
        captureId: source.captureId,
        captureActor: source.captureActor,
        sourceRunId: source.sourceRunId,
        lastCaptureAt: source.lastCaptureAt,
        lastPersistedAt: source.lastPersistedAt,
        dailyCudyrSavedAt: source.dailyCudyrSavedAt,
        dailyCudyrSavedBy: source.dailyCudyrSavedBy,
        applicationPending: source.applicationPending,
        verifiedContext: undefined,
        monthlyEvidence: source.monthlyEvidence,
        cudyrStatus: 'registrado' as const,
        resolvedSystemDeparture: false,
        movements: contextMovements,
        exclusion: undefined,
        warnings: [
          `Primer turno recuperado con ingreso hospitalario del censo ${context.date} y CUDYR de Eloísa.`,
        ],
      };
      const reconciled = reconcileCudyrDischarge(candidate);
      // A departure flag without its date/time cannot establish an earlier night's presence.
      if (
        reconciled.eligibility === 'por_revisar' ||
        (effectiveContext.resolvedSystemDeparture &&
          !context.correction?.actualDischarge &&
          !contextMovements.some(m => ['discharges', 'transfers'].includes(m.section)))
      )
        return [];
      consumed.add(source.key);
      return [reconciled];
    });
  return { ...data, rows: [...data.rows.filter(r => !consumed.has(r.key)), ...recovered] };
};
