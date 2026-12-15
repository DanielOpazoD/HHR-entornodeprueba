import { REGULAR_BEDS } from '@/constants/beds';
import { CensusManager } from '@/domain/CensusManager';
import { buildMovePatientPatches } from '@/hooks/controllers/bedManagementPatchController';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PatientData } from '@/types/domain/patient';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import { calculateOperationalHospitalizedDays } from '@/utils/clinicalDayUtils';
import type { RecoveryCase, ReviewExit } from './rayenRecoveryCases';

export function movementOptions(record: DailyRecord, item: RecoveryCase) {
  const patient = record.beds[item.bed];
  if (
    !patient ||
    patient.clinicalEpisodeId !== item.episode ||
    patient.isBlocked ||
    item.crib ||
    item.linkedCrib ||
    patient.clinicalCrib ||
    patient.bedMode === 'Cuna'
  )
    return null;
  const days = calculateOperationalHospitalizedDays(patient.admissionDate, record.date);
  const exits: Parameters<ReviewExit>[0][] = ['discharge', 'transfer'];
  if (days === null || days <= 1) exits.push('cma');
  const beds = REGULAR_BEDS.filter(({ id }) => {
    const target = record.beds[id];
    return (
      id !== item.bed &&
      target &&
      !target.isBlocked &&
      !target.patientName?.trim() &&
      !target.rut?.trim() &&
      !target.clinicalEpisodeId &&
      !target.clinicalCrib &&
      target.bedMode !== 'Cuna' &&
      CensusManager.validateMovement(
        { type: 'move', sourceBedId: item.bed, targetBedId: id },
        record
      ).isValid
    );
  });
  return { beds, exits };
}

export function movementPatch(
  record: DailyRecord,
  item: RecoveryCase,
  target: string,
  receipt: RayenManualReview
): DailyRecordPatch {
  const options = movementOptions(record, item);
  if (!options || (target !== item.bed && !options.beds.some(b => b.id === target)))
    throw new Error('Cama no disponible');
  // Keep the original capture bed if a second answer corrects the same move.
  // The audit event still names the actual source of each individual move.
  const previous = record.beds[item.bed]?.bedReview;
  const fromBedId =
    previous?.runId === receipt.runId &&
    previous.day === receipt.day &&
    previous.episode === receipt.episode &&
    previous.confirmedBedId === item.bed
      ? (previous.fromBedId ?? item.bed)
      : item.bed;
  const bedReview = { ...receipt, fromBedId, confirmedBedId: target };
  const dischargeReview = { ...receipt, answer: 'hospitalized' as const };
  if (target === item.bed) {
    const patch: DailyRecordPatch = {};
    if (item.kind === 'bed') patch['beds.' + item.bed + '.bedReview'] = bedReview;
    else patch['beds.' + item.bed + '.dischargeReview'] = dischargeReview;
    return patch;
  }
  const patch = buildMovePatientPatches(record, item.bed, target);
  const path = 'beds.' + target;
  const moved = patch[path] as PatientData;
  if (moved?.clinicalEpisodeId !== item.episode) throw new Error('Cambió el episodio');
  patch[path] = {
    ...moved,
    bedId: target,
    bedReview,
    ...(item.kind === 'discharge' ? { dischargeReview } : {}),
  };
  return patch;
}
