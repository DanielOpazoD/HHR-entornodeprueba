import { isOccupiedCensusPatient } from './censusReconciliationPredicates';
import { identityEvidence } from './identityReview';
import { ownerKey, reviewApplies } from './reviewReceipt';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type {
  RayenSyncCoverageIssue,
  RayenSyncEvent,
  RayenSyncStructuralIssueReason,
  RayenSyncDiagnosticContext,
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

const movements: Record<RayenSyncStructuralIssueReason, ['bed' | 'discharge', string] | null> = {
  'occupied-local-bed': ['bed', 'Verifica quién ocupa la cama antes de mover al paciente.'],
  'principal-bed-collision': [
    'bed',
    'Compara ambos episodios en Gestión de Camas antes de cambiar la ubicación.',
  ],
  'cma-physical-bed-collision': [
    'bed',
    'Confirma la cama física y revisa el destino del otro episodio al sincronizar.',
  ],
  'unconfirmed-principal-bed': [
    'bed',
    'Comprueba la ubicación en Gestión de Camas antes de asignar una cama.',
  ],
  'unverified-report-row': [
    'discharge',
    'Verifica el episodio y las fechas antes de registrar el egreso.',
  ],
  'episode-less-report-row': [
    'discharge',
    'Confirma la hospitalización y el destino antes de registrar el egreso.',
  ],
  'report-predates-admission': [
    'discharge',
    'El egreso es anterior al ingreso. Comprueba las fechas en Gestión de Camas.',
  ],
  'crib-conflict-blocks-discharge': [
    'discharge',
    'Comprueba por separado la ubicación de la madre y la cuna antes del egreso.',
  ],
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
  if (!match || key === match.bedId) return match;
  const follows = match.clinicalCrib
    ? key === 'C-' + match.bedId
    : reviewedMove(record, key, match.bedId);
  return follows ? match : undefined;
};

const alreadyAnswered = (item: RecoveryCase, record: DailyRecord) => {
  const { patient, kind, runId } = item;
  const review = patient[reviewField[kind]];
  if (!review || !reviewApplies(patient, review, record.date) || review.evidence !== item.evidence)
    return false;
  if (kind === 'devices') {
    if (item.sourceEvidence && patient.deviceReview?.sourceEvidence !== item.sourceEvidence)
      return false;
    if (patient.deviceReview?.active) return true;
  }
  if (kind === 'identity') return true;
  if (kind === 'bed' && patient.bedReview?.confirmedBedId === item.bed) return true;
  if (kind === 'discharge' && patient.dischargeReview?.answer === 'hospitalized') return true;
  return (
    review.runId === runId ||
    !record.rayenSyncHistory?.some(e => e.status === 'complete' && e.startedAt > review.at)
  );
};

const identityQuestion = (patient: PatientData, diagnostic: RayenSyncDiagnosticContext) => {
  const { document, patientName, clinicalEpisodeId, source } = diagnostic;
  if (clinicalEpisodeId !== patient.clinicalEpisodeId || !document || !patientName) return;
  if (source !== 'identity')
    return {
      evidence: fingerprint([source, document, patientName]),
      identity: undefined,
      guide: 'Difieren el RUT y la fecha de nacimiento. Comprueba ambos datos en origen.',
    };
  const evidence = identityEvidence(patient, document, patientName);
  const prior = patient.identityReview;
  return {
    evidence,
    identity: {
      localDocument:
        prior && prior.episode === clinicalEpisodeId && prior.evidence === evidence
          ? prior.localDocument
          : patient.rut,
      sourceDocument: document,
      sourceName: patientName,
    },
    guide: 'Comprueba el RUT del paciente antes de continuar.',
  };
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
    if (!isOccupiedCensusPatient(patient) || record.beds[bed]?.isBlocked) return;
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
  // An exit may follow a confirmed move, but only if the original bed and all its
  // destinations leave exactly one match. An incoming episode never identifies the occupant.
  let moved: string[] | undefined;
  const occupant = (
    kind: 'bed' | 'discharge',
    from: string,
    key?: string,
    sourceEpisode?: string
  ) => {
    let bed = from;
    const matches = (id: string) => {
      const patient = record.beds[id];
      return (
        patient &&
        (key
          ? occupancyKey(patient) === key
          : !!sourceEpisode && patient.clinicalEpisodeId === sourceEpisode)
      );
    };
    if (kind === 'discharge') {
      moved ??= Object.keys(record.beds).filter(id => record.beds[id]?.bedReview);
      const candidates = [from, ...moved.filter(id => reviewedMove(record, from, id))].filter(
        matches
      );
      if (candidates.length !== 1 || !candidates[0]) return;
      bed = candidates[0];
    } else if (!matches(bed)) return;
    const patient = record.beds[bed];
    const episode = patient?.clinicalEpisodeId;
    if (!patient || !episode || !findEpisode(episode)) return;
    return { bed, episode, crib: false, patient, runId };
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
    const action = movements[issue.reason];
    const { bedId, caseContext, diagnostic } = issue;
    if (
      !action ||
      !bedId ||
      caseContext?.isClinicalCrib ||
      (caseContext?.censusDate && caseContext.censusDate !== record.date) ||
      (diagnostic?.censusDate && diagnostic.censusDate !== record.date)
    )
      continue;
    const [kind, guide] = action;
    const target = occupant(kind, bedId, issue.occupancyKey, diagnostic?.clinicalEpisodeId);
    if (!target) continue;
    const incoming = [
      diagnostic?.patientName,
      diagnostic?.document,
      diagnostic?.sourceClinicalDay,
      diagnostic?.sourceClinicalTime,
    ]
      .filter(Boolean)
      .join(' · ');
    if (diagnostic?.source?.startsWith('identity')) {
      const question = identityQuestion(target.patient, diagnostic);
      if (question) add({ kind: 'identity', ...target, incoming, ...question });
      continue;
    }
    add({
      kind,
      ...target,
      guide,
      linkedCrib: issue.reason === 'crib-conflict-blocks-discharge',
      incoming,
      evidence: fingerprint([
        issue.occupancyKey || occupancyKey(target.patient),
        bedId,
        issue.reason,
        diagnostic?.clinicalEpisodeId,
        incoming,
        diagnostic?.sourceTimestamp,
        diagnostic?.detail,
      ]),
    });
  }
  for (const check of event?.structuralReview?.movementChecks ?? []) {
    const { bedId, reportedBedId } = check;
    const kind = reportedBedId ? 'bed' : 'discharge';
    const target = occupant(kind, bedId, check.occupancyKey);
    if (!target) continue;
    const { bed, episode } = target;
    if (!reportedBedId && items.has(JSON.stringify([kind, bed, false, episode]))) continue;
    add({
      kind,
      ...target,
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
  const unresolved = [...items.values()].filter(item => !alreadyAnswered(item, record));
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
