const { HttpsError } = require('firebase-functions/v2/https');
const crypto = require('node:crypto');
const {
  prepareSpecialtyPolicyApplication,
  normalizePublishedSpecialtyRules,
} = require('./specialtyPolicyApplication');
const { getHospitalRef } = require('../runtime/runtimeConfig');
const { createSantiagoCallable } = require('../runtime/santiagoCallable');
const { isAdminRole } = require('../auth/rolePredicates');
const {
  assertAuthorizedDailyRecordWriter,
} = require('../daily-record/dailyRecordWriteAuthorityFunctions');
const { SPECIALTIES, getPatient } = require('./specialtyDecisionContract');
const {
  normalizeCode,
  validCode,
  validatePolicy,
  isCurrentRapaNuiDay,
} = require('./specialtyRules');
const { assertTrustedSpecialtyPatient } = require('./specialtyAuditAuthority');

/**
 * @typedef {{
 *   schemaVersion?: number;
 *   revision: number;
 *   autoEnabled: boolean;
 *   memoryEnabled: boolean;
 *   aiMode: string;
 *   rules: Array<Record<string, unknown>>;
 *   memory: Array<{ id?: string; kind?: string; cie10Code?: string; specialty?: string; scope?: string; revision?: number }>;
 *   updatedByUid?: string;
 *   updatedAt?: string;
 *   aiMonthlyLimit?: number;
 * }} SpecialtyPolicyDoc
 */

/**
 * @param {import('firebase-functions/v2/https').FunctionsErrorCode} code
 * @param {string} message
 * @returns {never}
 */
const fail = (code, message) => {
  throw new HttpsError(code, message);
};
const assertPilotEnabled = () => {
  if (process.env.HHR_SPECIALTY_EPISODE_ASSIGNMENT !== 'enabled') {
    fail('failed-precondition', 'Specialty episode mode is disabled.');
  }
};
/** @param {FirestoreDocumentSnapshotLike} snapshot @returns {SpecialtyPolicyDoc} */
const readPolicy = snapshot =>
  snapshot.exists && snapshot.data()
    ? /** @type {SpecialtyPolicyDoc} */ (/** @type {unknown} */ (snapshot.data()))
    : {
        schemaVersion: 1,
        revision: 0,
        autoEnabled: false,
        memoryEnabled: false,
        aiMode: 'off',
        rules: [],
        memory: [],
      };
/**
 * @param {CallableContextLike} context
 * @param {ResolveRoleForEmailFn} resolveRoleForEmail
 */
const assertAdmin = async (context, resolveRoleForEmail) => {
  const { role } = await assertAuthorizedDailyRecordWriter({ context, resolveRoleForEmail });
  if (!isAdminRole(role))
    fail('permission-denied', 'Only administrators may publish specialty rules.');
  const uid = context.auth?.uid;
  if (!uid) fail('unauthenticated', 'Authentication required.');
  return { uid };
};
/**
 * @param {SpecialtyPolicyDoc} current
 * @param {unknown} expectedRevision
 */
const assertExpectedRevision = (current, expectedRevision) => {
  if (!Number.isInteger(expectedRevision) || expectedRevision !== current.revision) {
    fail('aborted', 'Specialty catalog changed; reload before publishing.');
  }
};
/** @param {unknown} policy */
const assertPolicy = policy => {
  if (!validatePolicy(policy) || JSON.stringify(policy).length > 256 * 1024) {
    fail('invalid-argument', 'Invalid specialty catalog.');
  }
};

/**
 * @param {{
 *   firestore: FirestoreDatabaseLike;
 *   resolveRoleForEmail: ResolveRoleForEmailFn;
 *   Timestamp?: FirestoreTimestampStaticLike;
 * }} deps
 */
const createSpecialtyPolicyFunctions = ({
  firestore: rawFirestore,
  resolveRoleForEmail,
  Timestamp = require('firebase-admin/firestore').Timestamp,
}) => {
  const firestore = /** @type {FirestoreLike} */ (/** @type {unknown} */ (rawFirestore));
  /**
   * @param {Record<string, any> | null | undefined} data
   * @param {CallableContextLike} context
   */
  const publishSpecialtyMemoryHandler = async (data, context) => {
    const { uid: actorUid } = await assertAdmin(context, resolveRoleForEmail);
    assertPilotEnabled();
    if (
      data?.confirmed !== true ||
      !isCurrentRapaNuiDay(data?.date) ||
      !['bed', 'clinicalCrib'].includes(data?.target) ||
      typeof data?.bedId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,40}$/.test(data.bedId) ||
      typeof data?.episodeId !== 'string' ||
      !data.episodeId.trim() ||
      !SPECIALTIES.has(data?.specialty) ||
      ['', 'Otro'].includes(data.specialty)
    ) {
      fail('invalid-argument', 'Explicit current-episode memory confirmation is required.');
    }
    const hospital = getHospitalRef(firestore);
    const policyRef = hospital.collection('specialtyPolicies').doc('active');
    const authorityPolicyRef = hospital.collection('settings').doc('rayenImportPolicy');
    const recordRef = hospital.collection('dailyRecords').doc(data.date);
    return firestore.runTransaction(
      /** @param {FirestoreTransactionLike} transaction */ async transaction => {
        const [policySnapshot, recordSnapshot, authorityPolicySnapshot] = await Promise.all([
          transaction.get(policyRef),
          transaction.get(recordRef),
          transaction.get(authorityPolicyRef),
        ]);
        if (
          !authorityPolicySnapshot.exists ||
          authorityPolicySnapshot.data()?.schemaVersion !== 2
        ) {
          fail('failed-precondition', 'Server clinical authority is required first.');
        }
        if (!recordSnapshot.exists) fail('failed-precondition', 'Daily record is unavailable.');
        const patient = /** @type {Record<string, any> | null | undefined} */ (
          getPatient(recordSnapshot.data(), data.bedId, data.target)
        );
        if (
          !patient ||
          patient.clinicalEpisodeId !== data.episodeId ||
          patient.specialty !== data.specialty ||
          patient.specialtyAssignment?.decisionId !== data.expectedDecisionId ||
          !['manual', 'manual_ai'].includes(patient.specialtyAssignment?.source)
        ) {
          fail('aborted', 'Specialty decision or episode changed.');
        }
        await assertTrustedSpecialtyPatient({ transaction, hospitalRef: hospital, patient });
        const code = normalizeCode(patient.cie10Code);
        if (!validCode(code) || code !== data.expectedCie10Code) {
          fail('aborted', 'Diagnosis changed; reload before publishing memory.');
        }
        const policy = readPolicy(policySnapshot);
        if (policy.revision > 0) assertPolicy(policy);
        assertExpectedRevision(policy, data.expectedRevision);
        const id = `memory_${crypto.createHash('sha256').update(`${code}|all`).digest('hex').slice(0, 20)}`;
        const existing = policy.memory.find(rule => normalizeCode(rule.cie10Code) === code);
        if (existing) {
          if (existing.specialty !== data.specialty)
            fail('already-exists', 'Conflicting memory requires review.');
          return { status: 'already_published', revision: policy.revision, code, scope: 'all' };
        }
        const next = {
          ...policy,
          revision: policy.revision + 1,
          memory: [
            ...policy.memory,
            {
              id,
              kind: 'assign',
              cie10Code: code,
              specialty: data.specialty,
              scope: 'all',
              revision: 1,
            },
          ],
          updatedByUid: actorUid,
          updatedAt: new Date().toISOString(),
        };
        assertPolicy(next);
        transaction.set(policyRef, next);
        return { status: 'published', revision: next.revision, code, scope: 'all' };
      }
    );
  };

  /**
   * @param {Record<string, any> | null | undefined} data
   * @param {CallableContextLike} context
   */
  const configureSpecialtyPolicyHandler = async (data, context) => {
    const { uid: actorUid } = await assertAdmin(context, resolveRoleForEmail);
    assertPilotEnabled();
    if (
      data?.confirmed !== true ||
      typeof data.autoEnabled !== 'boolean' ||
      typeof data.memoryEnabled !== 'boolean' ||
      !['off', 'consultative'].includes(data.aiMode)
    ) {
      fail('invalid-argument', 'Explicit specialty policy confirmation is required.');
    }
    if (
      (data.rules !== undefined && !Array.isArray(data.rules)) ||
      (data.memory !== undefined && !Array.isArray(data.memory))
    ) {
      fail('invalid-argument', 'Rules and memory must be complete replacement lists.');
    }
    const hospital = getHospitalRef(firestore);
    const policyRef = hospital.collection('specialtyPolicies').doc('active');
    const authorityPolicyRef = hospital.collection('settings').doc('rayenImportPolicy');
    return firestore.runTransaction(
      /** @param {FirestoreTransactionLike} transaction */ async transaction => {
        const [snapshot, authorityPolicySnapshot] = await Promise.all([
          transaction.get(policyRef),
          transaction.get(authorityPolicyRef),
        ]);
        if (
          !authorityPolicySnapshot.exists ||
          authorityPolicySnapshot.data()?.schemaVersion !== 2
        ) {
          fail('failed-precondition', 'Server clinical authority is required first.');
        }
        const current = readPolicy(snapshot);
        if (current.revision > 0) assertPolicy(current);
        assertExpectedRevision(current, data.expectedRevision);
        const next = {
          ...current,
          revision: current.revision + 1,
          autoEnabled: data.autoEnabled,
          memoryEnabled: data.memoryEnabled,
          aiMode: data.aiMode,
          updatedByUid: actorUid,
          ...(data.rules !== undefined
            ? { rules: normalizePublishedSpecialtyRules(data.rules) }
            : {}),
          ...(data.memory !== undefined
            ? { memory: normalizePublishedSpecialtyRules(data.memory) }
            : {}),
          ...(data.aiRubrics ? { aiRubrics: data.aiRubrics } : {}),
          ...(data.diagnosisLabels ? { diagnosisLabels: data.diagnosisLabels } : {}),
          ...(Number.isInteger(data.aiMonthlyLimit) ? { aiMonthlyLimit: data.aiMonthlyLimit } : {}),
          updatedAt: new Date().toISOString(),
        };
        assertPolicy(next);
        const application = await prepareSpecialtyPolicyApplication({
          transaction,
          hospital,
          policy: next,
          Timestamp,
          date: data.applyDate,
          actorUid,
        });
        transaction.set(policyRef, next);
        if (application.record) {
          transaction.set(application.recordRef, application.record);
          for (const decision of application.decisions) {
            transaction.set(
              application.recordRef.collection('specialtyDecisions').doc(decision.decisionId),
              decision
            );
          }
        }
        return {
          appliedDecisions: application.decisions.length,
          applicationStatus: application.status,
          revision: next.revision,
          autoEnabled: next.autoEnabled,
          memoryEnabled: next.memoryEnabled,
          aiMode: next.aiMode,
          ruleCount: next.rules.length,
          memoryCount: next.memory.length,
        };
      }
    );
  };

  return {
    publishSpecialtyMemorySantiago: createSantiagoCallable(publishSpecialtyMemoryHandler, {
      concurrency: 10,
    }),
    configureSpecialtyPolicySantiago: createSantiagoCallable(configureSpecialtyPolicyHandler, {
      concurrency: 10,
    }),
  };
};

module.exports = { createSpecialtyPolicyFunctions };
