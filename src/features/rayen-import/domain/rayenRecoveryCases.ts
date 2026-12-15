import { identityEvidence } from './identityReview';
import { ownerKey, reviewApplies } from './reviewReceipt';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type {
  RayenSyncCoverageIssue,
  RayenSyncEvent,
  RayenSyncStructuralIssueReason,
} from '@/types/domain/rayenSync';
import {
  collectClinicalFillCandidates,
  uniqueClinicalEpisodes,
  type ClinicalFillCandidate,
} from './clinicalFillCandidates';
import { fingerprint } from './clinicalIncrementalSync';

export const deviceEvidence = (patient: PatientData) =>
  fingerprint([
    patient.devices,
    Object.fromEntries(
      (patient.devices ?? []).flatMap(type => {
        const detail = patient.deviceDetails?.[type];
        if (!detail) return [];
        const { removalDate, note, ...other } = detail;
        return [[type, { ...other, ...(removalDate && { removalDate }), ...(note && { note }) }]];
      })
    ),
    patient.deviceInstanceHistory ?? [],
  ]);

const movements: Record<RayenSyncStructuralIssueReason, string | null> = {
  'occupied-local-bed': 'Verifica quién ocupa la cama antes de mover al paciente.',
  'principal-bed-collision':
    'Compara ambos episodios en Gestión de Camas antes de cambiar la ubicación.',
  'cma-physical-bed-collision':
    'Confirma la cama física y revisa el destino del otro episodio al sincronizar.',
  'unconfirmed-principal-bed':
    'Comprueba la ubicación en Gestión de Camas antes de asignar una cama.',
  'unverified-report-row': 'Verifica el episodio y las fechas antes de registrar el egreso.',
  'episode-less-report-row':
    'Confirma la hospitalización y el destino antes de registrar el egreso.',
  'report-predates-admission':
    'El egreso es anterior al ingreso. Comprueba las fechas en Gestión de Camas.',
  'crib-conflict-blocks-discharge':
    'Comprueba por separado la ubicación de la madre y la cuna antes del egreso.',
  'admission-date-policy': null,
  'previous-census-continuity': null,
  'historical-reconstruction': null,
  'historical-admission-evidence': null,
  'structural-write-rejected': null,
  unclassified: null,
};

export type ReviewExit = (
  action: 'discharge' | 'transfer' | 'cma',
  bedId: string,
  patient: PatientData,
  guard: () => boolean
) => void;

export type RecoveryCase = {
  linkedCrib?: boolean;
  kind: 'devices' | 'bed' | 'discharge' | 'identity';
  correctingAt?: string;
  identity?: { localDocument: string; sourceDocument: string; sourceName: string };
  bed: string;
  crib: boolean;
  episode: string;
  patient: PatientData;
  evidence: string;
  runId: string;
  guide: string;
  incoming?: string;
  sourceEvidence?: string;
};

export const recoveryCaseKey = (item: RecoveryCase) =>
  JSON.stringify([
    item.kind,
    item.bed,
    item.crib,
    item.episode,
    item.evidence,
    item.runId,
    item.sourceEvidence,
    item.correctingAt,
    ownerKey(item.patient),
    item.patient[reviewField[item.kind]]?.at,
  ]);

export const occupancyKey = (p: PatientData) =>
  fingerprint([
    p.clinicalEpisodeId,
    p.admissionDate,
    p.admissionTime,
    p.clinicalCrib?.clinicalEpisodeId,
  ]);

export const reviewField = {
  identity: 'identityReview',
  devices: 'deviceReview',
  bed: 'bedReview',
  discharge: 'dischargeReview',
} as const;

export const isReviewableDeviceIssue = (issue: RayenSyncCoverageIssue) =>
  issue.source === 'devices' &&
  (['source_timeout', 'source_unavailable'].includes(issue.reason) ||
    (issue.reason === 'structural_conflict' && !!issue.deviceConflict)) &&
  (!issue.cause ||
    ['source_timeout', 'source_unavailable', 'invalid_response'].includes(issue.cause));

// A bed correction resolves only location. Other questions can follow the
// episode when this exact synchronization has a confirmed source and destination.
const reviewedMove = (record: DailyRecord, from: string, to: string) => {
  const patient = record.beds[to];
  const review = patient?.bedReview;
  return (
    from !== to &&
    !!review &&
    !!patient?.clinicalEpisodeId &&
    review.day === record.date &&
    review.runId === record.rayenSync?.runId &&
    review.episode === patient.clinicalEpisodeId &&
    review.fromBedId === from &&
    review.confirmedBedId === to &&
    !patient.clinicalCrib &&
    patient.bedMode !== 'Cuna'
  );
};

const dischargeBed = (record: DailyRecord, from: string, key?: string, episode?: string) => {
  const candidates = Object.entries(record.beds).filter(
    ([bed, patient]) =>
      (bed === from || reviewedMove(record, from, bed)) &&
      (key ? occupancyKey(patient) === key : !!episode && patient.clinicalEpisodeId === episode)
  );
  return candidates.length === 1 ? candidates[0]?.[0] : undefined;
};

const deviceTarget = (
  record: DailyRecord,
  issue: RayenSyncCoverageIssue,
  findEpisode: (episode: string) => ClinicalFillCandidate | null | undefined
) => {
  if (!isReviewableDeviceIssue(issue)) return;
  const context = issue.diagnostic;
  const episode = context?.clinicalEpisodeId;
  if (!episode || (context.censusDate && context.censusDate !== record.date)) return;
  const key = issue.bedId === '*' ? context.bedId : issue.bedId;
  if (!key || (context.bedId && context.bedId !== key)) return;
  // The reader uses the parent's bed id for both occupants. Older snapshots may use C-.
  const match = findEpisode(episode);
  if (
    !match ||
    (key !== match.bedId &&
      !(match.clinicalCrib && key === 'C-' + match.bedId) &&
      (match.clinicalCrib || !reviewedMove(record, key, match.bedId)))
  )
    return;
  return match;
};

export function recoveryCases(record: DailyRecord | null | undefined): RecoveryCase[] {
  const sync = record?.rayenSync;
  if (!record?.date || !record.beds || !sync?.runId || sync.status === 'applied') return [];
  const runId = sync.runId;
  const event = record.rayenSyncHistory?.find(entry => entry.id === runId);
  if (event?.sourceDate && event.sourceDate !== record.date) return [];
  let episodes: ReturnType<typeof uniqueClinicalEpisodes> | undefined;
  const findEpisode = (episode: string) => {
    episodes ??= uniqueClinicalEpisodes(collectClinicalFillCandidates(record));
    return episodes.get(episode);
  };
  const items = new Map<string, RecoveryCase>();
  const add = (item: RecoveryCase) => {
    const { patient, kind, bed, episode, evidence } = item;
    if (
      !episode ||
      !patient.patientName?.trim() ||
      patient.isBlocked ||
      record.beds[bed]?.isBlocked
    )
      return;
    const group = JSON.stringify([kind, bed, item.crib, episode]);
    const previous = items.get(group);
    if (!previous) {
      items.set(group, item);
      return;
    }
    if (previous.evidence === evidence) {
      if (item.sourceEvidence) items.set(group, item);
      return;
    }
    if (kind === 'identity') delete previous.identity;
    previous.linkedCrib ||= item.linkedCrib;
    previous.guide = [...new Set([previous.guide, item.guide])].join(' ');
    previous.incoming = [...new Set([previous.incoming, item.incoming])]
      .filter(Boolean)
      .join(' · ');
    previous.evidence = fingerprint([previous.evidence, evidence]);
  };
  const pending = (item: RecoveryCase) => {
    const { patient, episode, kind, evidence } = item;
    const review = patient[reviewField[kind]];
    if (
      review &&
      reviewApplies(patient, review, record.date) &&
      review.episode === episode &&
      review.evidence === evidence &&
      (kind !== 'devices' ||
        !item.sourceEvidence ||
        patient.deviceReview?.sourceEvidence === item.sourceEvidence) &&
      (kind === 'identity' ||
        (kind === 'bed' && patient.bedReview?.confirmedBedId === item.bed) ||
        (kind === 'discharge' && patient.dischargeReview?.answer === 'hospitalized') ||
        (kind === 'devices' && !!patient.deviceReview?.active) ||
        review.runId === runId ||
        !(record.rayenSyncHistory ?? []).some(
          e => e.status === 'complete' && e.startedAt > review.at
        ))
    )
      return false;
    return true;
  };
  for (const issue of sync.coverage?.issues ?? event?.coverage?.issues ?? []) {
    const target = deviceTarget(record, issue, findEpisode);
    if (!target) continue;
    const { patient, bedId, clinicalCrib } = target;
    add({
      kind: 'devices',
      bed: bedId,
      episode: patient.clinicalEpisodeId!,
      crib: clinicalCrib,
      patient,
      runId,
      evidence: deviceEvidence(patient),
      sourceEvidence: issue.deviceConflict?.evidence,
      incoming: issue.deviceConflict?.summary,
      guide: issue.deviceConflict
        ? 'La lectura difiere de lo confirmado en HHR.'
        : 'Eloísa no pudo verificar los dispositivos.',
    });
  }
  const issues = [...(event?.structuralReview?.issues ?? [])].sort(
    (a, b) =>
      (a.bedId ?? '').localeCompare(b.bedId ?? '') ||
      a.reason.localeCompare(b.reason) ||
      fingerprint(a).localeCompare(fingerprint(b))
  );
  for (const issue of issues) {
    const guide = movements[issue.reason];
    const kind = [
      'unverified-report-row',
      'episode-less-report-row',
      'report-predates-admission',
      'crib-conflict-blocks-discharge',
    ].includes(issue.reason)
      ? 'discharge'
      : 'bed';
    const bed =
      kind === 'discharge' && issue.bedId
        ? dischargeBed(record, issue.bedId, issue.occupancyKey, issue.diagnostic?.clinicalEpisodeId)
        : issue.bedId;
    if (
      !guide ||
      !bed ||
      issue.caseContext?.isClinicalCrib ||
      (issue.caseContext?.censusDate && issue.caseContext.censusDate !== record.date) ||
      (issue.diagnostic?.censusDate && issue.diagnostic.censusDate !== record.date)
    )
      continue;
    const patient = record.beds[bed];
    const episode = patient?.clinicalEpisodeId;
    if (!patient || !episode || !findEpisode(episode)) continue;
    // An incoming move often identifies the other patient. Never treat that id as the local occupant.
    const key = occupancyKey(patient);
    if (
      issue.occupancyKey
        ? issue.occupancyKey !== key
        : issue.diagnostic?.clinicalEpisodeId !== episode
    )
      continue;
    const incoming = [
      issue.diagnostic?.patientName,
      issue.diagnostic?.document,
      issue.diagnostic?.sourceClinicalDay,
      issue.diagnostic?.sourceClinicalTime,
    ]
      .filter(Boolean)
      .join(' · ');
    if (issue.diagnostic?.source?.startsWith('identity')) {
      const { document, patientName, clinicalEpisodeId, source } = issue.diagnostic;
      if (clinicalEpisodeId !== episode || !document || !patientName) continue;
      const evidence =
        source === 'identity'
          ? identityEvidence(patient, document, patientName)
          : fingerprint([source, document, patientName]);
      const prior = patient.identityReview;
      add({
        kind: 'identity',
        bed,
        episode,
        patient,
        crib: false,
        runId,
        incoming,
        evidence,
        identity:
          source === 'identity'
            ? {
                localDocument:
                  prior?.episode === episode && prior.evidence === evidence
                    ? prior.localDocument
                    : patient.rut,
                sourceDocument: document,
                sourceName: patientName,
              }
            : undefined,
        guide:
          source === 'identity'
            ? 'Comprueba el RUT del paciente antes de continuar.'
            : 'Difieren el RUT y la fecha de nacimiento. Comprueba ambos datos en origen.',
      });
      continue;
    }
    const linkedCrib = issue.reason === 'crib-conflict-blocks-discharge';
    add({
      kind,
      bed,
      episode,
      crib: false,
      patient,
      runId,
      guide,
      linkedCrib,
      incoming,
      evidence: fingerprint([
        key,
        issue.bedId,
        issue.reason,
        issue.diagnostic?.clinicalEpisodeId,
        incoming,
        issue.diagnostic?.sourceTimestamp,
        issue.diagnostic?.detail,
      ]),
    });
  }
  for (const check of event?.structuralReview?.movementChecks ?? []) {
    const { bedId, reportedBedId } = check;
    const bed = reportedBedId ? bedId : dischargeBed(record, bedId, check.occupancyKey);
    if (!bed) continue;
    const patient = record.beds[bed];
    const episode = patient?.clinicalEpisodeId;
    if (
      !patient ||
      !episode ||
      occupancyKey(patient) !== check.occupancyKey ||
      !findEpisode(episode)
    )
      continue;
    const kind = reportedBedId ? 'bed' : 'discharge';
    if (!reportedBedId && items.has(JSON.stringify([kind, bed, false, episode]))) continue;
    add({
      kind,
      bed,
      patient,
      episode,
      runId,
      crib: false,
      evidence: fingerprint([
        check.occupancyKey,
        reportedBedId ? bed : '',
        reportedBedId ?? 'missing-from-ficha',
      ]),
      incoming: reportedBedId ? 'Cama ' + reportedBedId : undefined,
      guide: reportedBedId
        ? 'La cama informada difiere de la confirmada por el equipo.'
        : 'El paciente no aparece en la última lista completa de Ficha Médica. Verifica si sigue hospitalizado.',
    });
  }
  const unresolved = [...items.values()].filter(pending);
  const disputed = new Set(unresolved.filter(i => i.kind === 'identity').map(i => i.episode));
  return unresolved
    .filter(i => i.kind === 'identity' || !disputed.has(i.episode))
    .sort((a, b) => Number(a.kind === 'discharge') - Number(b.kind === 'discharge'));
}

export function syncIncidenceCounts(history: RayenSyncEvent[]) {
  const counts = new Map<string, { cause: string; count: number; last: string }>();
  for (const event of history) {
    const causes = new Set<string>();
    if (event.failureReason) causes.add(event.failureReason);
    for (const issue of event.coverage?.issues ?? [])
      causes.add(issue.source + ' / ' + (issue.cause ?? issue.reason));
    for (const issue of event.structuralReview?.issues ?? [])
      causes.add(
        'census / ' + (issue.diagnostic?.source?.startsWith('identity') ? 'identity' : issue.reason)
      );
    for (const check of event.structuralReview?.movementChecks ?? [])
      causes.add(check.reportedBedId ? 'census / bed-difference' : 'census / missing-from-ficha');
    for (const cause of causes) {
      const entry = counts.get(cause) ?? { cause, count: 0, last: event.startedAt };
      entry.count++;
      if (event.startedAt > entry.last) entry.last = event.startedAt;
      counts.set(cause, entry);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}
