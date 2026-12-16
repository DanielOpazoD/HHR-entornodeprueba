import { feasiblePrincipalMoveSourceBedIds, matchesBedMoveSource } from './principalBedMovePlan';
import { isOccupiedCensusPatient as isOccupied } from './censusReconciliationPredicates';
import type { PatientData } from '@/types/domain/patient';

/** Applies a reviewed census diff without overwriting occupied beds; pure and deterministic. */
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { CensusManager } from '@/domain/CensusManager';
import { BEDS, OCCUPANCY_ONLY_EXTRA_BED_IDS } from '@/constants/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeData, TransferData, CMAData } from '@/types/domain/movements';
import type { CensusImportDiff, DischargeEntry } from '../contracts/censusImportDiff';
import { officialCalendarDay, parseStatisticalEgresoStamp } from '../mapping/reportEgresoDateTime';
import { reportEgresoEntry, reportEgresoPatient } from '../mapping/reportEgresoMapping';
import { normalizeRut } from '@/utils/rutUtils';
import * as collisionApply from './applyBedOccupancyCollisionResolutions';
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
} from '@/application/census/movementProvenancePolicy';
import { buildMovementRow, type MovementStamp } from '@/application/census/movementRowBuilder';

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

/** The record's own day as ISO (accepts ISO or DD/MM/YYYY), for comparing against a corrected day. */
const isoDayOf = (date: string): string => {
  const iso = (date ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = (date ?? '').match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  const [, day, month, year] = dmy ?? [];
  if (day && month && year) return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return date ?? '';
};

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
  const expectedEpisode = entry.associatedClinicalCrib?.clinicalEpisodeId;
  return Boolean(expectedEpisode && patient.clinicalCrib?.clinicalEpisodeId === expectedEpisode);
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
  const skipped: SkippedOp[] = repairs.skipped.map(entry => ({ ...entry, kind: 'discharge' }));
  const applied = { admissions: 0, updates: 0, moves: 0, discharges: 0 };
  const effectiveDiff = filterRecordedOutcomeActions(current, diff);
  const collisionResult = collisionApply.applyBedOccupancyCollisionResolutions({
    current,
    diff: effectiveDiff,
    nextBeds,
    discharges,
    transfers,
    buildDischarge: (patient, entry) =>
      buildDischarge(patient, entry, current, ctx, false, 'manual'),
    buildTransfer: (patient, entry) => buildTransfer(patient, entry, current, ctx, 'manual'),
  });
  skipped.push(...collisionResult.skipped);
  for (const key of Object.keys(applied) as (keyof typeof applied)[]) {
    applied[key] += collisionResult.applied[key];
  }
  const collisionReceipts = collisionResult.resolutionReceipts;
  // Discharges: vacate the bed and append the matching movement record.
  for (const entry of effectiveDiff.discharges) {
    // An applied collision choice overrides older discharge evidence.
    if (
      collisionResult.consumedDischarges.includes(entry) ||
      collisionApply.isDischargeOverriddenByCollisionReview(effectiveDiff, entry, collisionReceipts)
    )
      continue;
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
    if (
      effectiveDiff.retainedBedCollisionResolutions?.some(
        receipt => receipt.selectedEpisodeId === subject.clinicalEpisodeId
      )
    ) {
      continue;
    }
    delete nextBeds[entry.bedId];
    // A discharge whose official island day is EARLIER than this census day: the bed is vacated here
    // (the patient really left before today), but its movement record belongs to that previous day —
    // it is filed there by the cross-day writer on confirm, not appended to today.
    if (entry.correctedDay && entry.correctedDay < isoDayOf(current.date)) {
      applied.discharges += 1;
      continue;
    }
    if (entry.kind === 'cma') cma.push(buildCma(subject, entry, ctx));
    else if (entry.kind === 'traslado') transfers.push(buildTransfer(subject, entry, current, ctx));
    else {
      const independentCribDeparture = hasIndependentClinicalCribOutcome(
        { ...current, discharges, transfers, cma },
        effectiveDiff.reportEgresos,
        subject.clinicalCrib
      );
      const associatedCrib =
        !independentCribDeparture && matchesAssociatedCrib(subject, entry)
          ? subject.clinicalCrib
          : undefined;
      // The newborn gets its own reversible movement. Keeping it in the mother's originalData too
      // would make either undo order fail because both rows would try to restore the same crib.
      const principalSnapshot =
        associatedCrib || independentCribDeparture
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
    if (egreso.correctedDay && egreso.correctedDay !== isoDayOf(current.date)) continue;
    // Check the growing outcome arrays, not just the pre-sync record: another path in this
    // same application may already have written this exact episode.
    if (hasRecordedReportOutcome({ ...current, discharges, transfers, cma }, egreso)) continue;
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
    if (target?.isBlocked || isOccupied(target)) {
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
  for (const entry of effectiveDiff.updates) {
    // A crib or other dependent change must not follow a failed placement onto another occupant.
    if (
      skipped.some(
        op => op.bedId === entry.bedId && (op.kind === 'move' || op.kind === 'admission')
      )
    ) {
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
    nextBeds[entry.bedId] = applyReviewedPatientChanges(existing, entry.patient, entry.changes);
    applied.updates += 1;
  }

  applyRayenDischargeVerification(nextBeds, effectiveDiff.pendingAdministrativeDischarges);

  // Vacating a catalog bed keeps its empty slot, as persistence requires. Visibility
  // still follows occupancy and activeExtraBeds; never retain the departed patient state.
  for (const bed of BEDS) {
    if (current.beds[bed.id] && !nextBeds[bed.id]) {
      nextBeds[bed.id] = createEmptyPatient(bed.id);
    }
  }

  const activeExtraBeds = [
    ...(current.activeExtraBeds ?? []).filter(bedId => !OCCUPANCY_ONLY_EXTRA_BED_IDS.has(bedId)),
    ...[...OCCUPANCY_ONLY_EXTRA_BED_IDS].filter(bedId => isOccupied(nextBeds[bedId])),
  ];

  const record: DailyRecord = {
    ...current,
    beds: nextBeds,
    activeExtraBeds: [...new Set(activeExtraBeds)],
    discharges,
    transfers,
    cma,
    rayenBedCollisionResolutions: mergeRayenBedCollisionResolutionReceipts(
      current.rayenBedCollisionResolutions ?? [],
      collisionResult.resolutionReceipts
    ),
    lastUpdated: ctx.now.toISOString(),
  };

  return { record, applied, skipped };
};
