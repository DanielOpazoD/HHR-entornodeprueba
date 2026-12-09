const { movementRestoreRecord } = require('../daily-record/movementRestoreSources');
const { isDeepStrictEqual } = require('node:util');
// Clinical specialty is a scalar on the patient. This module protects its
// provenance inside the existing DailyRecord transaction; it is not a second
// patient store or a client-side rule engine.
const SPECIALTIES = new Set([
  '',
  'Med Interna',
  'Cirugía',
  'Traumatología',
  'Ginecobstetricia',
  'Psiquiatría',
  'Pediatría',
  'Odontología',
  'Otro',
]);
/** @typedef {'bed' | 'clinicalCrib'} SpecialtyTarget */
/**
 * @typedef {{
 *   schemaVersion: 3,
 *   episodeId: string,
 *   decisionId: string,
 *   recordDate: string,
 *   source: 'manual' | 'rule' | 'manual_ai',
 *   actorUid?: string,
 *   decidedAt?: unknown,
 *   rule?: { id: string, revision: number, catalogRevision: number },
 *   ai?: JsonRecord,
 * }} SpecialtyAssignmentMeta
 */
/**
 * @typedef {{
 *   kind: 'manual' | 'accept_ai',
 *   bedId: string,
 *   target: SpecialtyTarget,
 *   episodeId: string,
 *   value: string,
 *   expectedDecisionId: string | null,
 *   requestId?: string,
 * }} ParsedSpecialtyIntent
 */
/**
 * @typedef {{
 *   bedId: string,
 *   target: SpecialtyTarget,
 *   episodeId: string,
 *   decisionId: string,
 *   recordDate: string | undefined,
 *   metadata: JsonRecord,
 *   previousValue: string,
 *   value: string,
 *   source: 'manual' | 'manual_ai',
 *   actorUid: string,
 *   decidedAt: unknown,
 *   ai?: JsonRecord,
 * }} SpecialtyDecisionAuditEntry
 */

/** @type {readonly SpecialtyTarget[]} */
const TARGETS = ['bed', 'clinicalCrib'];
/**
 * @param {unknown} value
 * @returns {string}
 */
const text = value => (typeof value === 'string' ? value.trim() : '');
/**
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/**
 * @param {unknown} value
 * @returns {value is string}
 */
const isValidSpecialtyDecisionId = value => /^[A-Za-z0-9_-]{1,120}$/.test(text(value));

class SpecialtyDecisionError extends Error {
  /**
   * @param {import('firebase-functions/v2/https').FunctionsErrorCode} code
   * @param {string} message
   * @param {string} [reason]
   */
  constructor(code, message, reason) {
    super(message);
    this.name = 'SpecialtyDecisionError';
    this.code = code;
    this.details = reason ? { reason } : undefined;
  }
}

/**
 * @template {DailyRecordDoc | JsonRecord | null | undefined} T
 * @param {T} record
 * @param {string} bedId
 * @param {string} target
 * @returns {0 extends 1 & NonNullable<T>['beds'] ? any : DailyRecordPatientDoc | null | undefined}
 */
const getPatient = (record, bedId, target) => {
  const beds = /** @type {Record<string, DailyRecordPatientDoc | undefined> | undefined} */ (
    record?.beds
  );
  return /** @type {any} */ (
    target === 'clinicalCrib' ? beds?.[bedId]?.clinicalCrib : beds?.[bedId]
  );
};

/**
 * @param {unknown} value
 * @returns {ParsedSpecialtyIntent | null}
 */
const parseSpecialtyIntent = value => {
  if (value === undefined || value === null) return null;
  if (!object(value)) {
    throw new SpecialtyDecisionError('invalid-argument', 'Invalid specialty intent.');
  }
  const kind = value.kind === 'manual' || value.kind === 'accept_ai' ? value.kind : null;
  const target = value.target === 'bed' || value.target === 'clinicalCrib' ? value.target : null;
  if (!kind || !target) {
    throw new SpecialtyDecisionError('invalid-argument', 'Invalid specialty intent.');
  }
  const bedId = text(value.bedId);
  const episodeId = text(value.episodeId);
  const specialty = typeof value.value === 'string' ? value.value : null;
  const expectedDecisionId =
    value.expectedDecisionId === null ||
    (typeof value.expectedDecisionId === 'string' && value.expectedDecisionId.length <= 120)
      ? value.expectedDecisionId
      : undefined;
  if (
    !bedId ||
    bedId.includes('.') ||
    !episodeId ||
    episodeId.length > 160 ||
    specialty === null ||
    !SPECIALTIES.has(specialty) ||
    expectedDecisionId === undefined
  ) {
    throw new SpecialtyDecisionError('invalid-argument', 'Invalid specialty intent fields.');
  }
  if (
    kind === 'accept_ai' &&
    (typeof value.requestId !== 'string' ||
      !/^[A-Za-z0-9_-]{12,100}$/.test(value.requestId) ||
      !specialty ||
      specialty === 'Otro')
  ) {
    throw new SpecialtyDecisionError('invalid-argument', 'Invalid Jev acceptance.');
  }
  return {
    kind,
    bedId,
    target,
    episodeId,
    value: specialty,
    expectedDecisionId,
    ...(kind === 'accept_ai' ? { requestId: /** @type {string} */ (value.requestId) } : {}),
  };
};

// Firestore maps and validated clients may enumerate the same keys differently.
// Compare values and types; ordering of object keys is not a clinical change.
/**
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
const sameMeta = (left, right) => isDeepStrictEqual(left ?? null, right ?? null);
/**
 * @param {unknown} meta
 * @param {DailyRecordPatientDoc | JsonRecord | null | undefined} patient
 * @returns {meta is SpecialtyAssignmentMeta}
 */
const validExistingMeta = (meta, patient) =>
  object(meta) &&
  meta.schemaVersion === 3 &&
  text(meta.episodeId) === text(patient?.clinicalEpisodeId) &&
  Boolean(text(meta.decisionId)) &&
  /^\d{4}-\d{2}-\d{2}$/.test(text(meta.recordDate)) &&
  (meta.source === 'manual' || meta.source === 'rule' || meta.source === 'manual_ai');

// An episode-less record can still be an occupied legacy patient. Preserve its
// scalar only when the occupant and admission anchor are unchanged; otherwise
// require a confirmed episode instead of carrying it to a replacement patient.
/**
 * @param {DailyRecordPatientDoc | JsonRecord | null | undefined} remote
 * @param {DailyRecordPatientDoc | JsonRecord | null | undefined} candidate
 * @returns {boolean}
 */
const sameLegacyOccupant = (remote, candidate) => {
  const name = text(remote?.patientName).toLowerCase();
  const candidateName = text(candidate?.patientName).toLowerCase();
  const document = text(remote?.rut)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const candidateDocument = text(candidate?.rut)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const admission = text(remote?.firstSeenDate || remote?.admissionDate);
  const candidateAdmission = text(candidate?.firstSeenDate || candidate?.admissionDate);
  return Boolean(
    admission &&
    admission === candidateAdmission &&
    text(remote?.admissionTime) === text(candidate?.admissionTime) &&
    (document || candidateDocument
      ? document && document === candidateDocument && (!name || name === candidateName)
      : name && name === candidateName)
  );
};

/**
 * @param {DailyRecordDoc | JsonRecord | null | undefined} record
 * @param {(entry: { bedId: string, target: SpecialtyTarget, patient: DailyRecordPatientDoc }) => void} fn
 * @returns {void}
 */
const eachTarget = (record, fn) => {
  for (const bedId of Object.keys(record?.beds || {})) {
    for (const target of TARGETS) {
      const patient = getPatient(record, bedId, target);
      if (object(patient)) fn({ bedId, target, patient });
    }
  }
};

/**
 * Mutates a fresh candidate built inside the authoritative transaction.
 * No metadata supplied by a client is promoted to trusted provenance.
 *
 * @param {{
 *   remoteRecord: DailyRecordDoc | JsonRecord | null | undefined,
 *   priorRecord?: DailyRecordDoc | JsonRecord | null | undefined,
 *   candidate: DailyRecordDoc,
 *   intent?: ParsedSpecialtyIntent | null,
 *   patch?: JsonRecord | null,
 *   actorUid?: string | null,
 *   mutationId?: string | null,
 *   now?: unknown,
 *   aiDecision?: JsonRecord | null,
 *   guardScalarChanges?: boolean,
 * }} params
 * @returns {SpecialtyDecisionAuditEntry[]}
 */
const protectSpecialtyDecisions = ({
  remoteRecord,
  priorRecord,
  candidate,
  intent,
  patch,
  actorUid,
  mutationId,
  now,
  aiDecision,
  guardScalarChanges = true,
}) => {
  const restoredRecord = movementRestoreRecord(remoteRecord, candidate);
  /** @type {SpecialtyDecisionAuditEntry[]} */
  const decisions = [];
  let intentApplied = false;
  if (intent) {
    const scalarPath =
      intent.target === 'clinicalCrib'
        ? `beds.${intent.bedId}.clinicalCrib.specialty`
        : `beds.${intent.bedId}.specialty`;
    if (
      !patch ||
      Object.keys(patch).length !== 1 ||
      !Object.prototype.hasOwnProperty.call(patch, scalarPath)
    ) {
      throw new SpecialtyDecisionError(
        'invalid-argument',
        'A specialty decision must be the only change in its patch.'
      );
    }
  }
  eachTarget(candidate, ({ bedId, target, patient }) => {
    const remote = getPatient(remoteRecord, bedId, target);
    const episodeId = text(patient.clinicalEpisodeId);
    const remoteEpisodeId = text(remote?.clinicalEpisodeId);
    const sameEpisode = Boolean(episodeId && episodeId === remoteEpisodeId);
    const isIntentTarget = Boolean(intent && intent.bedId === bedId && intent.target === target);
    const scalarPath =
      target === 'clinicalCrib'
        ? `beds.${bedId}.clinicalCrib.specialty`
        : `beds.${bedId}.specialty`;

    if (isIntentTarget && intent) {
      if (!sameEpisode || !object(remote) || !episodeId || intent.episodeId !== episodeId) {
        throw new SpecialtyDecisionError('aborted', 'Specialty episode changed.');
      }
      if (
        !patch ||
        !Object.prototype.hasOwnProperty.call(patch, scalarPath) ||
        patch[scalarPath] !== intent.value ||
        !isValidSpecialtyDecisionId(mutationId) ||
        !text(actorUid)
      ) {
        throw new SpecialtyDecisionError(
          'invalid-argument',
          'Specialty intent does not match patch.'
        );
      }
      const validActorUid = /** @type {string} */ (actorUid);
      const currentMeta = validExistingMeta(remote.specialtyAssignment, remote)
        ? remote.specialtyAssignment
        : null;
      if ((currentMeta?.decisionId ?? null) !== intent.expectedDecisionId) {
        throw new SpecialtyDecisionError('aborted', 'Specialty decision changed.');
      }
      if (
        intent.kind === 'manual' &&
        currentMeta?.source === 'manual' &&
        text(remote.specialty) === intent.value
      ) {
        throw new SpecialtyDecisionError(
          'failed-precondition',
          'Specialty was already manually confirmed for this episode.'
        );
      }
      if (
        intent.kind === 'accept_ai' &&
        (!aiDecision ||
          aiDecision.requestId !== intent.requestId ||
          currentMeta ||
          text(remote.specialty))
      ) {
        throw new SpecialtyDecisionError('aborted', 'Jev suggestion is no longer acceptable.');
      }
      // Malformed metadata or a legacy scalar is protected but can be corrected
      // by an explicit human action from a fresh authoritative view.
      /** @type {'manual' | 'manual_ai'} */
      const source = intent.kind === 'accept_ai' ? 'manual_ai' : 'manual';
      const nextMeta = {
        schemaVersion: 3,
        episodeId,
        decisionId: mutationId,
        recordDate: candidate.date,
        source,
        actorUid: validActorUid,
        decidedAt: now,
        ...(aiDecision ? { ai: aiDecision } : {}),
      };
      patient.specialty = intent.value;
      patient.specialtyAssignment = nextMeta;
      // A manual primary selection replaces its dependent classification in the
      // same transaction. The caller still sends exactly one authorized scalar;
      // a delayed second UI patch must never clear another patient's fields.
      if (intent.kind === 'manual') {
        patient.secondarySpecialty = null;
        if (intent.value !== 'Ginecobstetricia') {
          patient.ginecobstetriciaType = null;
          patient.deliveryRoute = null;
          patient.deliveryDate = null;
          patient.deliveryCesareanLabor = null;
        }
      }
      decisions.push({
        bedId,
        target,
        episodeId,
        decisionId: mutationId,
        recordDate: candidate.date,
        metadata: nextMeta,
        previousValue: text(remote.specialty),
        value: intent.value,
        source,
        actorUid: validActorUid,
        decidedAt: now,
        ...(aiDecision ? { ai: aiDecision } : {}),
      });
      intentApplied = true;
      return;
    }

    if (sameEpisode && remote) {
      if (remote.specialtyAssignment !== undefined) {
        // Preserve trusted metadata even when an old client submits a full
        // snapshot that omitted it. Reject attempts to alter it.
        if (
          patient.specialtyAssignment !== undefined &&
          !sameMeta(patient.specialtyAssignment, remote.specialtyAssignment)
        ) {
          throw new SpecialtyDecisionError(
            'failed-precondition',
            'Specialty metadata is server-owned.'
          );
        }
        patient.specialtyAssignment = remote.specialtyAssignment;
      } else if (patient.specialtyAssignment !== undefined) {
        throw new SpecialtyDecisionError(
          'failed-precondition',
          'Specialty metadata is server-owned.'
        );
      }
      const scalarProtected = guardScalarChanges || remote.specialtyAssignment != null;
      if (scalarProtected && text(patient.specialty) !== text(remote.specialty)) {
        throw new SpecialtyDecisionError(
          'failed-precondition',
          'Specialty change requires explicit intent.',
          'specialty_explicit_intent_required'
        );
      }
      if (scalarProtected) patient.specialty = remote.specialty;
      return;
    }

    if (
      guardScalarChanges &&
      !remoteEpisodeId &&
      object(remote) &&
      (text(remote.specialty) || remote.specialtyAssignment != null)
    ) {
      const candidateOccupied = Boolean(text(patient.patientName) || text(patient.rut));
      if (candidateOccupied && sameLegacyOccupant(remote, patient)) {
        if (remote.specialtyAssignment != null || patient.specialtyAssignment != null) {
          throw new SpecialtyDecisionError(
            'failed-precondition',
            'Episode-less specialty provenance cannot be verified.'
          );
        }
        if (
          patch &&
          Object.prototype.hasOwnProperty.call(patch, scalarPath) &&
          text(patient.specialty) !== text(remote.specialty)
        ) {
          throw new SpecialtyDecisionError(
            'failed-precondition',
            'Specialty change requires explicit intent.'
          );
        }
        patient.specialty = remote.specialty;
        return;
      }
      if (candidateOccupied && !episodeId) {
        throw new SpecialtyDecisionError(
          'failed-precondition',
          'A protected legacy specialty requires a confirmed replacement episode.'
        );
      }
    }

    if (
      remote &&
      remoteEpisodeId &&
      !episodeId &&
      (text(patient.patientName) || text(patient.rut)) &&
      (remote.specialtyAssignment != null || text(remote.specialty))
    ) {
      throw new SpecialtyDecisionError(
        'failed-precondition',
        'A protected specialty requires a confirmed replacement episode.'
      );
    }

    // Movement or day-copy may carry an already confirmed decision. A truly
    // new episode starts pending; a client-supplied scalar is never authority.
    /** @type {DailyRecordPatientDoc | null} */
    let prior = null;
    let priorFromPreviousDay = false;
    if (episodeId) {
      for (const sourceRecord of [remoteRecord, restoredRecord, priorRecord]) {
        eachTarget(sourceRecord, ({ patient: previous }) => {
          if (!prior && text(previous.clinicalEpisodeId) === episodeId) {
            prior = previous;
            priorFromPreviousDay = sourceRecord === priorRecord;
          }
        });
      }
    }
    if (!prior && priorRecord && (text(patient.patientName) || text(patient.rut))) {
      /** @type {DailyRecordPatientDoc[]} */
      const legacyMatches = [];
      eachTarget(priorRecord, ({ patient: previous }) => {
        // Old censuses may have a human-selected scalar without episode metadata.
        // Carry it only for one unambiguous occupant with the same admission.
        if (
          previous.specialtyAssignment == null &&
          (!episodeId || !text(previous.clinicalEpisodeId)) &&
          text(previous.rut) &&
          text(patient.rut) &&
          text(previous.patientName) &&
          text(patient.patientName) &&
          sameLegacyOccupant(previous, patient)
        ) {
          legacyMatches.push(previous);
        }
      });
      if (legacyMatches.length === 1) {
        prior = legacyMatches[0] ?? null;
        priorFromPreviousDay = true;
      }
    }
    if (patient.specialtyAssignment != null) {
      if (
        !prior ||
        !validExistingMeta(prior.specialtyAssignment, prior) ||
        !sameMeta(patient.specialtyAssignment, prior.specialtyAssignment) ||
        (!priorFromPreviousDay && text(patient.specialty) !== text(prior.specialty))
      ) {
        throw new SpecialtyDecisionError(
          'failed-precondition',
          'Specialty metadata requires a confirmed episode.'
        );
      }
      if (priorFromPreviousDay) patient.specialty = prior.specialty;
      return;
    }
    if (prior?.specialtyAssignment != null) {
      if (
        !validExistingMeta(prior.specialtyAssignment, prior) ||
        (!priorFromPreviousDay && text(patient.specialty) !== text(prior.specialty))
      ) {
        throw new SpecialtyDecisionError('failed-precondition', 'Confirmed specialty changed.');
      }
      // Only the first import of a new day may replace Eloísa's suggestion with
      // yesterday's confirmed value for the exact same clinical episode.
      patient.specialty = prior.specialty;
      patient.specialtyAssignment = prior.specialtyAssignment;
    }
    if (guardScalarChanges) patient.specialty = prior ? text(prior.specialty) : '';
  });
  if (intent && !intentApplied) {
    throw new SpecialtyDecisionError('aborted', 'Specialty target is no longer present.');
  }
  return decisions;
};

module.exports = {
  SPECIALTIES,
  SpecialtyDecisionError,
  parseSpecialtyIntent,
  protectSpecialtyDecisions,
  getPatient,
  isValidSpecialtyDecisionId,
  validExistingMeta,
};
