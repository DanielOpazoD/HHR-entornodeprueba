import { REGULAR_BEDS } from '@/constants/beds';
import { CensusManager } from '@/domain/CensusManager';
import { buildMovePatientPatches } from '@/hooks/controllers/bedManagementPatchController';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PatientData } from '@/types/domain/patient';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import { calculateOperationalHospitalizedDays } from '@/utils/clinicalDayUtils';
import { signReview, ownerKey } from './reviewReceipt';
import { uniqueOwner } from './identityReview';
import { recoveryCases, type RecoveryCase, type ReviewExit } from './rayenRecoveryCases';

export function movementExits(record: DailyRecord, item: RecoveryCase) {
  const patient = record.beds[item.bed];
  if (
    (item.kind !== 'bed' && item.kind !== 'discharge') ||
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
  return exits;
}

export function movementOptions(record: DailyRecord, item: RecoveryCase, cases?: RecoveryCase[]) {
  const exits = movementExits(record, item);
  if (!exits) return null;
  const patient = record.beds[item.bed]!;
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
  const pending = cases ?? recoveryCases(record);
  const disputed = new Set(pending.filter(c => c.kind === 'identity').map(c => c.bed));
  const swaps =
    REGULAR_BEDS.some(b => b.id === item.bed) &&
    uniqueOwner(record, patient) &&
    !disputed.has(item.bed)
      ? REGULAR_BEDS.filter(({ id }) => {
          const peer = record.beds[id];
          return (
            id !== item.bed &&
            !disputed.has(id) &&
            peer?.patientName?.trim() &&
            !peer.isBlocked &&
            !peer.clinicalCrib &&
            peer.bedMode !== 'Cuna' &&
            uniqueOwner(record, peer)
          );
        })
      : [];
  return { beds, exits, swaps, pending };
}

// A swap is bound to the peer explicitly chosen by the reviewer, not just to a bed.
export function validDestination(
  options: ReturnType<typeof movementOptions>,
  target: string,
  peer: PatientData | undefined,
  swapKey?: string
) {
  if (!options) return false;
  return swapKey
    ? !!peer && ownerKey(peer) === swapKey && options.swaps.some(b => b.id === target)
    : options.beds.some(b => b.id === target);
}

export type RecentMove = {
  from: string;
  to: string;
  episode: string;
  at: string;
  runId: string;
  peerKey?: string;
};

// Only the last confirmed move in the open dialog can be reversed. Use the
// occupants as they are now, never a saved copy of their clinical fields.
export function reversibleMove(
  record: DailyRecord,
  move: RecentMove,
  item: RecoveryCase,
  actor: string
) {
  const { from, to, episode, at, runId, peerKey } = move;
  const occupant = record.beds[to];
  const peer = record.beds[from];
  const review = occupant?.bedReview;
  if (
    item.kind !== 'bed' ||
    item.bed !== to ||
    item.episode !== episode ||
    item.correctingAt !== at ||
    !review ||
    review.at !== at ||
    review.actorId !== actor ||
    review.confirmedBedId !== to ||
    review.day !== record.date ||
    review.runId !== runId ||
    (record.rayenSync?.runId && record.rayenSync.runId !== runId)
  )
    return false;
  const options = movementOptions(record, item);
  return (
    validDestination(options, from, peer, peerKey) &&
    (!peerKey ||
      (peer?.bedReview?.at === at &&
        peer.bedReview.actorId === actor &&
        peer.bedReview.confirmedBedId === from))
  );
}

export function movementPatch(
  record: DailyRecord,
  item: RecoveryCase,
  target: string,
  receipt: RayenManualReview,
  swapKey?: string
): DailyRecordPatch {
  const staying = target === item.bed;
  const options = staying ? null : movementOptions(record, item);
  const peer = record.beds[target];
  if (
    staying
      ? swapKey || !movementExits(record, item)
      : !validDestination(options, target, peer, swapKey)
  )
    throw new Error('Cama no disponible');
  // Both sides keep their original capture bed when the same move is corrected.
  // The signed answer still describes the actual route of each movement.
  const bedAnswer = (
    occupant: PatientData,
    from: string,
    to: string,
    answer: RayenManualReview
  ) => {
    const prior = occupant.bedReview;
    const sameRun =
      prior?.runId === answer.runId &&
      prior.day === answer.day &&
      prior.episode === answer.episode &&
      prior.confirmedBedId === from;
    const route =
      from === to
        ? 'Permanece en ' + from
        : (swapKey ? 'Intercambio · ' : 'Cambio · ') + from + ' → ' + to;
    return {
      ...signReview(occupant, answer, prior, route, 'Cama ' + prior?.confirmedBedId),
      fromBedId: sameRun ? (prior.fromBedId ?? from) : from,
      confirmedBedId: to,
    };
  };
  const patient = record.beds[item.bed]!;
  const dischargeReview =
    item.kind === 'discharge'
      ? {
          ...signReview(
            patient,
            receipt,
            patient.dischargeReview,
            'Continúa hospitalizado en ' + target,
            'Continúa hospitalizado'
          ),
          answer: 'hospitalized' as const,
        }
      : undefined;
  if (staying) {
    const patch: DailyRecordPatch = {};
    if (dischargeReview) patch['beds.' + item.bed + '.dischargeReview'] = dischargeReview;
    else patch['beds.' + item.bed + '.bedReview'] = bedAnswer(patient, item.bed, target, receipt);
    return patch;
  }
  const patch = buildMovePatientPatches(record, item.bed, target);
  if (swapKey && peer?.clinicalEpisodeId) {
    const reverse = 'beds.' + item.bed;
    const other = buildMovePatientPatches(record, target, item.bed)[reverse] as PatientData;
    const evidence =
      options?.pending.find(c => c.kind === 'bed' && c.bed === target)?.evidence ??
      'swap:' + receipt.at;
    patch[reverse] = {
      ...other,
      bedId: item.bed,
      bedReview: bedAnswer(peer, target, item.bed, {
        ...receipt,
        episode: peer.clinicalEpisodeId,
        evidence,
      }),
    };
  }
  const path = 'beds.' + target;
  const moved = patch[path] as PatientData;
  if (moved?.clinicalEpisodeId !== item.episode) throw new Error('Cambió el episodio');
  patch[path] = {
    ...moved,
    bedId: target,
    bedReview: bedAnswer(patient, item.bed, target, receipt),
    ...(dischargeReview && { dischargeReview }),
  };
  return patch;
}
