import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { RayenReviewAnswer } from '@/types/domain/rayenSync';
import {
  collectClinicalFillCandidates,
  uniqueClinicalEpisodes,
  type ClinicalFillCandidate,
} from './clinicalFillCandidates';
import {
  deviceEvidence,
  recoveryCases,
  recoveryCaseKey,
  type RecoveryCase,
} from './rayenRecoveryCases';
import { reviewField, deviceSummary, snapshotAnswer, reviewApplies } from './reviewReceipt';

type Row = RayenReviewAnswer & {
  title: string;
  correction?: RecoveryCase;
  superseded?: boolean;
  closed?: boolean;
};
const titles = { devices: 'Dispositivos', bed: 'Cama', identity: 'Identidad', discharge: 'Egreso' };
// The history and the write guard use the same live episode, never a closed movement.
function correctionFor(
  record: DailyRecord,
  pending: RecoveryCase[],
  kind: RecoveryCase['kind'],
  target: ClinicalFillCandidate | null | undefined
): RecoveryCase | undefined {
  if (!target) return;
  const { bedId: bed, clinicalCrib: crib, patient } = target;
  const review = patient[reviewField[kind]];
  if (
    !review ||
    patient.isBlocked ||
    record.beds[bed]?.isBlocked ||
    !reviewApplies(patient, review, record.date) ||
    (kind !== 'devices' && (crib || patient.clinicalCrib || patient.bedMode === 'Cuna')) ||
    pending.some(p => p.episode === review.episode && (p.kind === kind || p.kind === 'identity'))
  )
    return;
  const item: RecoveryCase = {
    kind,
    bed,
    episode: review.episode,
    crib,
    patient,
    runId: record.rayenSync?.runId ?? review.runId,
    correctingAt: review.at,
    guide: 'La respuesta anterior quedará en el historial.',
    evidence: review.evidence,
  };
  if (kind === 'devices') {
    item.evidence = deviceEvidence(patient);
    item.sourceEvidence = patient.deviceReview?.sourceEvidence;
  }
  if (kind === 'identity' && patient.identityReview) {
    const { sourceName, sourceDocument, localDocument } = patient.identityReview;
    item.identity = { sourceName, sourceDocument, localDocument };
    item.incoming = sourceName + ' · ' + sourceDocument;
  }
  return item;
}

export function reviewHistory(record: DailyRecord, pending = recoveryCases(record)) {
  const rows: Row[] = [];
  const candidates = collectClinicalFillCandidates(record);
  const episodes = uniqueClinicalEpisodes(candidates);
  function add(patient: PatientData, bed: string, crib: boolean, closed: boolean) {
    const episode = patient.clinicalEpisodeId;
    if (!episode) return;
    for (const kind of Object.keys(reviewField) as RecoveryCase['kind'][]) {
      const review = patient[reviewField[kind]];
      if (!review || review.episode !== episode) continue;
      const title = [titles[kind], patient.patientName, crib ? 'Cuna ' + bed : bed].join(' · ');
      const fallback = {
        devices: deviceSummary(patient.deviceReview),
        bed: 'Cama ' + (patient.bedReview?.confirmedBedId ?? bed),
        discharge: 'Continúa hospitalizado',
        identity: 'Identidad verificada',
      }[kind];
      const row: Row = { title, ...snapshotAnswer(review, fallback), closed };
      if (!closed) {
        const correction = correctionFor(record, pending, kind, episodes.get(episode));
        if (correction) row.correction = correction;
      }
      rows.push(
        row,
        ...(review.previous ?? []).map(answer => ({ ...answer, title, superseded: true }))
      );
    }
  }
  for (const { patient, bedId, clinicalCrib } of candidates)
    add(patient, bedId, clinicalCrib, false);
  for (const [label, list] of [
    ['Alta', record.discharges],
    ['Traslado', record.transfers],
    ['CMA', record.cma],
  ] as const) {
    for (const movement of list ?? []) {
      if (movement.deletedAt) continue;
      const p = movement.originalData;
      if (p) add(p, movement.bedName, false, true);
      if (p?.clinicalCrib) add(p.clinicalCrib, movement.bedName, true, true);
      const stamp = movement.movementProvenance;
      if (stamp?.source === 'manual')
        rows.push({
          day: record.date,
          at: stamp.classifiedAt,
          by: stamp.classifiedBy || 'Sin autor registrado',
          actorId: stamp.classifiedBy ?? '',
          title: label + ' · ' + movement.patientName,
          summary: 'Egreso registrado · ' + movement.bedName,
          closed: true,
        });
    }
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at));
}
// Recheck only the requested correction. Closed movements and the timeline are display-only.
export function canReviewCase(record: DailyRecord, item: RecoveryCase) {
  const key = recoveryCaseKey(item);
  const pending = recoveryCases(record);
  if (item.correctingAt === undefined) return pending.some(c => recoveryCaseKey(c) === key);
  const episodes = uniqueClinicalEpisodes(collectClinicalFillCandidates(record));
  const correction = correctionFor(record, pending, item.kind, episodes.get(item.episode));
  return !!correction && recoveryCaseKey(correction) === key;
}
