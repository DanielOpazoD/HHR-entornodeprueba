import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { RayenReviewAnswer } from '@/types/domain/rayenSync';
import { collectClinicalFillCandidates, uniqueClinicalEpisodes } from './clinicalFillCandidates';
import {
  deviceEvidence,
  recoveryCases,
  recoveryCaseKey,
  reviewField,
  type RecoveryCase,
} from './rayenRecoveryCases';
import { deviceSummary, snapshotAnswer, reviewApplies } from './reviewReceipt';

type Row = RayenReviewAnswer & {
  title: string;
  correction?: RecoveryCase;
  superseded?: boolean;
  closed?: boolean;
};
const titles = { devices: 'Dispositivos', bed: 'Cama', identity: 'Identidad', discharge: 'Egreso' };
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
      const ids = patient.identityReview;
      const canCorrect =
        !closed &&
        !patient.isBlocked &&
        !record.beds[bed]?.isBlocked &&
        reviewApplies(patient, review, record.date) &&
        episodes.get(episode) &&
        !pending.some(p => p.episode === episode && (p.kind === kind || p.kind === 'identity')) &&
        (kind === 'devices' || (!crib && !patient.clinicalCrib && patient.bedMode !== 'Cuna'));
      if (canCorrect)
        row.correction = {
          kind,
          bed,
          episode,
          crib,
          patient,
          runId: record.rayenSync?.runId ?? review.runId,
          correctingAt: review.at,
          guide: 'La respuesta anterior quedará en el historial.',
          evidence: kind === 'devices' ? deviceEvidence(patient) : review.evidence,
          ...(kind === 'devices' && { sourceEvidence: patient.deviceReview?.sourceEvidence }),
          ...(kind === 'identity' &&
            ids && {
              identity: {
                sourceName: ids.sourceName,
                sourceDocument: ids.sourceDocument,
                localDocument: ids.localDocument,
              },
              incoming: ids.sourceName + ' · ' + ids.sourceDocument,
            }),
        };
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
// Always check the latest record. Only a correction needs to rebuild the signed history.
export function canReviewCase(record: DailyRecord, item: RecoveryCase) {
  const key = recoveryCaseKey(item);
  const pending = recoveryCases(record);
  if (item.correctingAt === undefined) return pending.some(c => recoveryCaseKey(c) === key);
  return reviewHistory(record, pending).some(
    row => row.correction && recoveryCaseKey(row.correction) === key
  );
}
