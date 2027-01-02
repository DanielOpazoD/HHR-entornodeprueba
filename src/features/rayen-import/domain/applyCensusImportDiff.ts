import { toIsoDay } from './censusDayPolicy';
import {
  isWithinCrossDayLookback,
  MAX_CROSS_DAY_CORRECTION_LOOKBACK_DAYS,
} from './planPreviousDayEdits';
import { feasiblePrincipalMoveSourceBedIds, matchesBedMoveSource } from './principalBedMovePlan';
import {
  isOccupiedCensusPatient as isOccupied,
  isUnavailableForAdmission,
} from './censusReconciliationPredicates';
import type { PatientData } from '@/types/domain/patient';

/** Applies a reviewed census diff without overwriting occupied beds; pure and deterministic. */
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { CensusManager } from '@/domain/CensusManager';
import { BEDS, OCCUPANCY_ONLY_EXTRA_BED_IDS } from '@/constants/beds';
import { NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE } from '@/shared/census/neonatalHospitalizationPolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeData, TransferData, CMAData } from '@/types/domain/movements';
import type { CensusImportDiff, DischargeEntry } from '../contracts/censusImportDiff';
import { officialCalendarDay, parseStatisticalEgresoStamp } from '../mapping/reportEgresoDateTime';
import { reportEgresoEntry, reportEgresoPatient } from '../mapping/reportEgresoMapping';
import { normalizeRut, isSameDocument } from '@/utils/rutUtils';
import { applyRayenDischargeVerification } from './applyRayenDischargeVerification';
import type { RayenBedCollisionResolutionReceipt } from '@/types/domain/rayenSync';
import { matchesDischargeSubject } from './dischargeSubjectIdentity';
import {
  hasIndependentClinicalCribOutcome,
  hasRecordedReportOutcome,
} from './censusDischargeHistory';
import { filterRecordedOutcomeActions } from './filterRecordedOutcomeActions';
import {
  appendAssociatedClinicalCribDischarge,
  recordedMaternalDischarge,
} from './associatedClinicalCribDischarge';
import { applyClinicalCribDischargeRepairs } from './clinicalCribDischargeRepairs';
import { applyReviewedPatientChanges, patientAfterBedMove } from './patientSyncPolicy';
import { newbornOwnRut } from './clinicalCribMaternalAssociation';
import { calendarDateForMovement } from '@/utils/movementCalendarDate';
import {
  buildMovementProvenance,
  type MovementProvenanceSeed,
} from '@/domain/movements/movementProvenancePolicy';
import { buildMovementRow, type MovementStamp } from '@/domain/movements/movementRowBuilder';

interface MovementProvenanceContext {
  now: Date;
  actor?: string;
  syncRunId: string;
}

const rayenProvenanceSeed = (
  ctx: MovementProvenanceContext,
  source: 'manual' | 'gestion_camas'
): MovementProvenanceSeed =>
  source === 'manual'
    ? { source, actor: ctx.actor, at: ctx.now.toISOString() }
    : { source, actor: ctx.actor, at: ctx.now.toISOString(), syncRunId: ctx.syncRunId };

/**
 * Altas and transfers share one date/time contract, independent of their owning census record.
 * The official calendar day is the movement date; only entries without it reconstruct one.
 */
const buildImportedMovementStamp = (
  entry: DischargeEntry,
  censusDate: string,
  now: Date,
  source: 'manual' | 'gestion_camas'
): MovementStamp => {
  const time = entry.correctedTime || calendarStampInClinicalTimeZone(now).hhmm;
  if (source !== 'gestion_camas') return { time, movementDate: censusDate };
  const official = officialCalendarDay(
    entry.correctedDay,
    entry.correctedTime,
    entry.correctedCalendarDay
  );
  return official
    ? { time, movementDate: official, movementDateSource: 'official' }
    : { time, movementDate: calendarDateForMovement(entry.correctedDay || censusDate, time) };
};

const BED_DEF = new Map(BEDS.map(bed => [bed.id, bed]));

const hhmm = (now: Date): string => calendarStampInClinicalTimeZone(now).hhmm;

export interface ApplyContext {
  /** Generates unique ids for the movement records. */
  idFactory: () => string;
  /** Reference "now" for timestamps (defaults to new Date()). */
  now?: Date;
  /** Attributable user and run for provenance of Gestión de Camas movements. */
  actor?: string;
  syncRunId: string;
}

export interface ResolvedApplyContext {
  idFactory: () => string;
  now: Date;
  actor?: string;
  syncRunId: string;
}

export interface SkippedOp {
  kind: 'admission' | 'move' | 'update' | 'discharge' | 'bed-collision';
  bedId: string;
  reason: string;
}

export interface ApplyResult {
  record: DailyRecord;
  applied: { admissions: number; updates: number; moves: number; discharges: number };
  skipped: SkippedOp[];
}

export const mergeRayenBedCollisionResolutionReceipts = (
  current: readonly RayenBedCollisionResolutionReceipt[],
  latest: readonly RayenBedCollisionResolutionReceipt[]
): RayenBedCollisionResolutionReceipt[] => {
  const receipts = new Map(current.map(receipt => [receipt.id, receipt] as const));
  for (const receipt of latest) {
    receipts.delete(receipt.id);
    receipts.set(receipt.id, receipt);
  }
  return Array.from(receipts.values()).slice(-50);
};

export const buildDischarge = (
  patient: PatientData,
  entry: DischargeEntry,
  record: DailyRecord,
  ctx: ResolvedApplyContext,
  isNested = false,
  provenanceSource: 'manual' | 'gestion_camas' = 'gestion_camas'
): DischargeData => ({
  ...buildMovementRow({
    id: ctx.idFactory(),
    patient,
    bedId: entry.bedId,
    bedDef: BED_DEF.get(entry.bedId),
    stamp: buildImportedMovementStamp(entry, record.date, ctx.now, provenanceSource),
    isNested,
    provenance: rayenProvenanceSeed(ctx, provenanceSource),
  }),
  status: entry.status,
  dischargeType: !isNested && entry.status === 'Vivo' ? 'Domicilio (Habitual)' : undefined,
});

const matchesAssociatedCrib = (patient: PatientData, entry: DischargeEntry): boolean => {
  const expected = entry.associatedClinicalCrib;
  const crib = patient.clinicalCrib;
  if (!expected || !crib?.patientName?.trim()) return false;
  if (crib.clinicalEpisodeId && expected.clinicalEpisodeId) {
    return crib.clinicalEpisodeId === expected.clinicalEpisodeId;
  }
  return (
    !crib.clinicalEpisodeId &&
    crib.patientName.trim().toLocaleUpperCase() === expected.patientName.trim().toLocaleUpperCase()
  );
};

export const buildTransfer = (
  patient: PatientData,
  entry: DischargeEntry,
  record: DailyRecord,
  ctx: ResolvedApplyContext,
  provenanceSource: 'manual' | 'gestion_camas' = 'gestion_camas'
): TransferData => ({
  ...buildMovementRow({
    id: ctx.idFactory(),
    patient,
    bedId: entry.bedId,
    bedDef: BED_DEF.get(entry.bedId),
    stamp: buildImportedMovementStamp(entry, record.date, ctx.now, provenanceSource),
    isNested: false,
    provenance: rayenProvenanceSeed(ctx, provenanceSource),
  }),
  evacuationMethod: '',
  receivingCenter: '',
});

export const buildCma = (
  patient: PatientData,
  entry: DischargeEntry,
  ctx: ResolvedApplyContext
): CMAData => {
  const id = ctx.idFactory();
  return {
    ...CensusManager.formatCMAData(patient, entry.bedId),
    id,
    timestamp: ctx.now.toISOString(),
    dischargeTime: entry.correctedTime || hhmm(ctx.now),
    clinicalEpisodeId: patient.clinicalEpisodeId,
    movementProvenance: buildMovementProvenance({
      movementId: id,
      ...rayenProvenanceSeed(ctx, 'gestion_camas'),
    }),
  };
};

/** Normalize mainland report clocks only when no API-corrected time is available. */
const reportEgresoTime = (fechaEgreso: string): string =>
  parseStatisticalEgresoStamp(fechaEgreso)?.hhmm ?? '';

const matchesUpdateEpisodeOwnership = (
  existing: PatientData,
  entry: CensusImportDiff['updates'][number]
): string | null => {
  const isCribOnlyUpdate =
    entry.changes.length > 0 &&
    entry.changes.every(
      change => change.field === 'clinicalCrib' || change.field === 'hasCompanionCrib'
    );
  const existingParentEp = existing.clinicalEpisodeId?.trim() || '';
  const expectedParentEp =
    entry.patient?.clinicalEpisodeId?.trim() ||
    (!isCribOnlyUpdate ? entry.source?.encounterId?.trim() || '' : '');
  if (existingParentEp && expectedParentEp && existingParentEp !== expectedParentEp) {
    return 'El ocupante de la cama cambió de episodio.';
  }
  const expectedParentRut = (isCribOnlyUpdate ? entry.patient?.rut : entry.rut)?.trim() || '';
  if (
    (!existingParentEp || !expectedParentEp) &&
    existing.rut?.trim() &&
    expectedParentRut &&
    !isSameDocument(existing.rut, expectedParentRut)
  ) {
    return 'El ocupante de la cama cambió de identidad.';
  }
  if (isCribOnlyUpdate) {
    const cribChange = entry.changes.find(change => change.field === 'clinicalCrib');
    const existingCrib = existing.clinicalCrib;
    if (cribChange && existingCrib?.patientName?.trim()) {
      const fromCrib = cribChange.from as PatientData | undefined;
      const expectedCribEp =
        fromCrib?.clinicalEpisodeId?.trim() ||
        (cribChange.to === undefined ? entry.source?.encounterId?.trim() || '' : '');
      const existingCribEp = existingCrib.clinicalEpisodeId?.trim() || '';
      if (expectedCribEp && existingCribEp && existingCribEp !== expectedCribEp) {
        return 'La cuna clínica de la cama corresponde a otro episodio.';
      }
      const expectedCribRut =
        fromCrib?.rut?.trim() || (cribChange.to === undefined ? entry.rut?.trim() || '' : '');
      if (
        (!expectedCribEp || !existingCribEp) &&
        expectedCribRut &&
        existingCrib.rut?.trim() &&
        !isSameDocument(existingCrib.rut, expectedCribRut)
      ) {
        return 'La cuna clínica de la cama corresponde a otro paciente.';
      }
    }
  }
  return null;
};

const dischargeIdentityMismatchReason = (patient: PatientData, entry: DischargeEntry): string => {
  const expected = entry.expectedOccupant;
  if (!expected || expected.clinicalEpisodeId) {
    return 'La cama ahora corresponde a otro paciente.';
  }
  const sameRun = Boolean(
    normalizeRut(patient.rut) && normalizeRut(patient.rut) === normalizeRut(expected.rut)
  );
  if (sameRun && (!expected.admissionDate || !expected.admissionTime)) {
    return 'No se pudo confirmar la identidad del ocupante (falta el sello de ingreso).';
  }
  return 'La cama ahora corresponde a otro paciente.';
};

export const applyCensusImportDiff = (
  current: DailyRecord,
  diff: CensusImportDiff,
  context: ApplyContext
): ApplyResult => {
  const ctx: ResolvedApplyContext = {
    idFactory: context.idFactory,
    now: context.now ?? new Date(),
    actor: context.actor,
    syncRunId: context.syncRunId,
  };
  const recordDay = toIsoDay(current.date ?? '') || (current.date ?? '');
  const nextBeds: Record<string, PatientData> = { ...current.beds };
  const repairs = applyClinicalCribDischargeRepairs(
    current,
    diff.clinicalCribDischargeRepairs,
    ctx.now,
    ctx.actor
  );
  const discharges: DischargeData[] = [...repairs.discharges];
  const transfers: TransferData[] = [...current.transfers];
  const cma: CMAData[] = [...current.cma];
  // These lists grow throughout the import, including outcomes from collision decisions.
  const outcomes = { ...current, discharges, transfers, cma };
  const skipped: SkippedOp[] = repairs.skipped.map(entry => ({ ...entry, kind: 'discharge' }));
  const effectiveDiff = filterRecordedOutcomeActions(current, diff);
  const retained = new Set(
    effectiveDiff.retainedBedCollisionResolutions?.map(r => r.selectedEpisodeId)
  );
  const applied = { admissions: 0, updates: 0, moves: 0, discharges: 0 };
  // Discharges: vacate the bed and append the matching movement record.
  for (const entry of effectiveDiff.discharges) {
    const subject = current.beds[entry.bedId];
    if (!isOccupied(subject)) continue; // nothing to discharge (already gone)
    if (!matchesDischargeSubject(subject, entry)) {
      skipped.push({
        kind: 'discharge',
        bedId: entry.bedId,
        reason: dischargeIdentityMismatchReason(subject, entry),
      });
      continue;
    }
    if (subject.clinicalEpisodeId !== undefined && retained.has(subject.clinicalEpisodeId))
      continue;
    if (
      entry.correctedDay &&
      entry.correctedDay < recordDay &&
      !isWithinCrossDayLookback(entry.correctedDay, recordDay)
    ) {
      skipped.push({
        kind: 'discharge',
        bedId: entry.bedId,
        reason: `El egreso corresponde al ${entry.correctedDay} (más de ${MAX_CROSS_DAY_CORRECTION_LOOKBACK_DAYS} días atrás); revisa y egresa la cama manualmente.`,
      });
      continue;
    }
    const promotedCrib = entry.promotedClinicalCrib;
    if (
      promotedCrib &&
      promotedCrib.targetBedId !== entry.bedId &&
      isUnavailableForAdmission(nextBeds[promotedCrib.targetBedId])
    ) {
      skipped.push({
        kind: 'discharge',
        bedId: entry.bedId,
        reason: `La cama destino (${promotedCrib.targetBedId}) para hospitalizar al RN dejó de estar disponible.`,
      });
      continue;
    }
    // A reviewed replacement can already occupy this bed. Only vacate the original subject.
    if (nextBeds[entry.bedId] === subject) delete nextBeds[entry.bedId];
    if (promotedCrib) {
      nextBeds[promotedCrib.targetBedId] = promotedCrib.patient;
    }
    // A discharge whose official island day is EARLIER than this census day: the bed is vacated here
    // (the patient really left before today), but its movement record belongs to that previous day —
    // it is filed there by the cross-day writer on confirm, not appended to today.
    if (entry.correctedDay && entry.correctedDay < recordDay) {
      applied.discharges += 1;
      continue;
    }
    if (entry.kind === 'cma') cma.push(buildCma(subject, entry, ctx));
    else if (entry.kind === 'traslado') transfers.push(buildTransfer(subject, entry, current, ctx));
    else {
      const independentCribDeparture = hasIndependentClinicalCribOutcome(
        outcomes,
        effectiveDiff.reportEgresos,
        subject.clinicalCrib
      );
      const associatedCrib =
        !promotedCrib && !independentCribDeparture && matchesAssociatedCrib(subject, entry)
          ? {
              ...subject.clinicalCrib!,
              ...(entry.associatedClinicalCrib?.clinicalEpisodeId &&
              !subject.clinicalCrib?.clinicalEpisodeId
                ? { clinicalEpisodeId: entry.associatedClinicalCrib.clinicalEpisodeId }
                : {}),
            }
          : undefined;
      const cribStaysActiveSeparately =
        Boolean(promotedCrib) ||
        Boolean(
          subject.clinicalCrib?.clinicalEpisodeId &&
          effectiveDiff.admissions.some(
            admission =>
              admission.patient.clinicalEpisodeId === subject.clinicalCrib?.clinicalEpisodeId
          )
        );
      // The newborn either has its own reversible movement or stays active in its own bed.
      // Keeping it inside the mother's originalData would duplicate the active newborn on undo.
      const principalSnapshot =
        associatedCrib || independentCribDeparture || cribStaysActiveSeparately
          ? { ...subject, clinicalCrib: undefined }
          : subject;
      const recordedMother = recordedMaternalDischarge(current, entry);
      if (!recordedMother) discharges.push(buildDischarge(principalSnapshot, entry, current, ctx));
      if (associatedCrib) {
        appendAssociatedClinicalCribDischarge(
          discharges,
          recordedMother,
          buildDischarge(associatedCrib, entry, current, ctx, true)
        );
      }
    }
    applied.discharges += 1;
  }

  // 1b) Independently reported outcomes, including an attached RN with its own official report.
  //     Reuse an exact known episode when available; otherwise synthesize the report-only patient.
  for (const egreso of effectiveDiff.reportEgresos ?? []) {
    // With the report fetched for [D, D+1] (the source files late egresos a day ahead), the list also
    // carries egresos of a DIFFERENT island day. Only log here those whose corrected island day IS
    // this census day; earlier ones are filed on their real day by the cross-day writer, and later
    // ones belong to a future sync.
    if (egreso.correctedDay && egreso.correctedDay !== recordDay) continue;
    // Check the growing outcome arrays, not just the pre-sync record: another path in this
    // same application may already have written this exact episode.
    if (hasRecordedReportOutcome(outcomes, egreso)) continue;
    const currentCrib =
      egreso.fromClinicalCrib && egreso.encounterId
        ? Object.entries(current.beds).find(
            ([, principal]) => principal.clinicalCrib?.clinicalEpisodeId === egreso.encounterId
          )
        : undefined;
    // Preserve the known newborn's admission and reversible snapshot instead of synthesizing
    // a second sparse report row with a source-formatted bed label.
    const knownCrib = currentCrib?.[1].clinicalCrib;
    const patient = knownCrib
      ? { ...knownCrib, rut: newbornOwnRut(knownCrib) }
      : reportEgresoPatient(egreso);
    const entry = {
      ...reportEgresoEntry(egreso),
      ...(currentCrib ? { bedId: currentCrib[0] } : {}),
    };
    const time = egreso.correctedTime || reportEgresoTime(egreso.fechaEgreso) || hhmm(ctx.now);
    if (egreso.kind === 'traslado') {
      transfers.push({ ...buildTransfer(patient, entry, current, ctx), time });
    } else if (egreso.kind === 'cma') {
      cma.push({ ...buildCma(patient, entry, ctx), dischargeTime: time });
    } else {
      const nested = egreso.fromClinicalCrib === true;
      discharges.push({
        ...buildDischarge(patient, entry, current, ctx, nested),
        diagnosis: egreso.diagnostico?.trim() || patient.pathology,
        time,
      });
    }
    applied.discharges += 1;
  }

  // Recheck against the beds left by actual discharges and reviewed decisions.
  // A failed link must invalidate its predecessors before any source is cleared.
  const intents = effectiveDiff.moves.map(move => {
    const source = nextBeds[move.fromBedId];
    const matches = isOccupied(source) && matchesBedMoveSource(source, move);
    return {
      sourceBedId: matches ? move.fromBedId : undefined,
      targetBedId: move.toBedId,
      move,
      source,
    };
  });
  const safeSources = feasiblePrincipalMoveSourceBedIds(intents, nextBeds);
  for (const bedId of safeSources) delete nextBeds[bedId];
  for (const { sourceBedId, targetBedId, move, source } of intents) {
    if (!source || !sourceBedId || !safeSources.has(sourceBedId)) {
      skipped.push({
        kind: 'move',
        bedId: targetBedId,
        reason: 'Revisa el origen y el destino del traslado en el censo.',
      });
      continue;
    }
    nextBeds[targetBedId] = patientAfterBedMove(source, move, ctx.now);
    applied.moves += 1;
  }

  // 3) Admissions: only into a free bed.
  for (const entry of effectiveDiff.admissions) {
    const target = nextBeds[entry.bedId];
    if (isUnavailableForAdmission(target)) {
      skipped.push({
        kind: 'admission',
        bedId: entry.bedId,
        reason: target.isBlocked ? 'Cama bloqueada.' : 'Cama ocupada.',
      });
      continue;
    }
    nextBeds[entry.bedId] = entry.patient;
    applied.admissions += 1;
  }

  // 4) Updates: merge only the changed Rayen-sourced fields, preserving app-managed data.
  // A dependent change must not follow a failed placement onto another occupant.
  const failedPlacements = new Set(
    skipped.filter(op => op.kind === 'move' || op.kind === 'admission').map(op => op.bedId)
  );
  for (const entry of effectiveDiff.updates) {
    if (failedPlacements.has(entry.bedId)) {
      skipped.push({
        kind: 'update',
        bedId: entry.bedId,
        reason: 'Vuelve a sincronizar tras confirmar la cama.',
      });
      continue;
    }
    const existing = nextBeds[entry.bedId];
    if (!isOccupied(existing)) {
      skipped.push({ kind: 'update', bedId: entry.bedId, reason: 'Sin paciente en la cama.' });
      continue;
    }
    const ownershipMismatch = matchesUpdateEpisodeOwnership(existing, entry);
    if (ownershipMismatch) {
      skipped.push({ kind: 'update', bedId: entry.bedId, reason: ownershipMismatch });
      continue;
    }
    nextBeds[entry.bedId] = applyReviewedPatientChanges(existing, entry.patient, entry.changes);
    applied.updates += 1;
  }

  applyRayenDischargeVerification(nextBeds, effectiveDiff.pendingAdministrativeDischarges);

  // Auto-clear the CMA bed-change reminder once Gestión de Camas confirms an inpatient bed.
  for (const bedId of effectiveDiff.confirmedCmaConversionBedIds ?? []) {
    const patient = nextBeds[bedId];
    const review = patient?.bedReview;
    if (!review) continue;
    if (review.evidence === 'cma-overnight-stay') {
      const { bedReview: _clearedReview, ...rest } = patient;
      nextBeds[bedId] = rest;
    } else if (review.fromBedId?.startsWith('CMA_')) {
      const { fromBedId: _clearedFromBedId, ...remainingReview } = review;
      nextBeds[bedId] = { ...patient, bedReview: remainingReview };
    }
  }

  // Auto-clear the neonatal crib->AMQI reminder once Eloísa confirms the exact episode in a regular AMQI bed.
  for (const { bedId, episodeId } of effectiveDiff.confirmedNeonatalHospitalizations ?? []) {
    const patient = nextBeds[bedId];
    if (
      patient?.clinicalEpisodeId === episodeId &&
      patient.bedReview?.evidence === NEONATAL_HOSPITALIZATION_BED_REVIEW_EVIDENCE
    ) {
      const { bedReview: _clearedReview, ...rest } = patient;
      nextBeds[bedId] = rest;
    }
  }

  // Vacating a catalog bed keeps its empty slot, as persistence requires. Visibility
  // still follows occupancy and activeExtraBeds; never retain the departed patient state.
  for (const bed of BEDS) {
    if (current.beds[bed.id] && !nextBeds[bed.id]) {
      nextBeds[bed.id] = createEmptyPatient(bed.id);
    }
  }

  const activeExtraBeds = [...OCCUPANCY_ONLY_EXTRA_BED_IDS].filter(bedId =>
    isOccupied(nextBeds[bedId])
  );

  const record: DailyRecord = {
    ...outcomes,
    beds: nextBeds,
    activeExtraBeds: [...new Set(activeExtraBeds)],
    rayenBedCollisionResolutions: mergeRayenBedCollisionResolutionReceipts(
      current.rayenBedCollisionResolutions ?? [],
      []
    ),
    lastUpdated: ctx.now.toISOString(),
  };

  return { record, applied, skipped };
};
