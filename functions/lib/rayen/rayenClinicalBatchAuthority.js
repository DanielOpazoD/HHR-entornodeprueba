const { HttpsError } = require('firebase-functions/v2/https');

const POLICY_SCHEMA_VERSION = 2;

/**
 * @typedef {{
 *   id?: string;
 *   sourceDate?: string;
 *   status?: string;
 *   policy?: { mode?: string; clinicalBatchMode?: string; revision?: number };
 * }} RayenSyncRunEvent
 */

/** @returns {never} */
const failPolicyAuthority = () => {
  throw new HttpsError(
    'failed-precondition',
    'Clinical enrichment is not authorized by the current global policy.'
  );
};

/** @param {FirestoreDocumentSnapshotLike | null | undefined} snapshot */
const parseGlobalPolicy = snapshot => {
  if (!snapshot?.exists) failPolicyAuthority();
  const policy = snapshot.data?.() || {};
  if (
    policy.schemaVersion !== POLICY_SCHEMA_VERSION ||
    policy.mode !== 'preview' ||
    policy.clinicalBatchMode !== 'enforced' ||
    typeof policy.revision !== 'number' ||
    !Number.isInteger(policy.revision) ||
    policy.revision < 1
  ) {
    failPolicyAuthority();
  }
  return /** @type {{ schemaVersion: number; mode: string; clinicalBatchMode: string; revision: number }} */ (
    policy
  );
};

/**
 * @param {{
 *   record: (DailyRecordDoc & { rayenSyncHistory?: RayenSyncRunEvent[] }) | null | undefined;
 *   payload: { runId?: string; authorityDate?: string; mode?: string } & Record<string, unknown>;
 * }} input
 */
const assertRayenClinicalRunAuthority = ({ record, payload }) => {
  const runEvent = Array.isArray(record?.rayenSyncHistory)
    ? record.rayenSyncHistory.find(
        /** @param {RayenSyncRunEvent | null | undefined} event */ event =>
          event?.id === payload.runId
      )
    : null;
  if (
    !runEvent ||
    record?.date !== payload.authorityDate ||
    runEvent?.sourceDate !== payload.authorityDate
  ) {
    failPolicyAuthority();
  }
  return { runEvent, sourceDate: /** @type {string} */ (runEvent.sourceDate) };
};

/**
 * Binds a callable request to the server-confirmed policy frozen by its census run.
 * A policy change during a run deliberately invalidates the old request so a new run
 * can retry under one coherent authority decision.
 * @typedef {{
 *   policySnapshot: FirestoreDocumentSnapshotLike | null | undefined;
 *   record: (DailyRecordDoc & { rayenSyncHistory?: RayenSyncRunEvent[] }) | null | undefined;
 *   payload: { runId?: string; authorityDate?: string; mode?: string } & Record<string, unknown>;
 * }} RayenClinicalBatchAuthorityInput
 * @param {RayenClinicalBatchAuthorityInput} input
 * @param {boolean} [archive]
 */
const assertRayenClinicalBatchAuthority = (
  { policySnapshot, record, payload },
  archive = false
) => {
  const globalPolicy = parseGlobalPolicy(policySnapshot);
  const { runEvent, sourceDate } = assertRayenClinicalRunAuthority({ record, payload });
  const runPolicy = runEvent?.policy;

  if (
    globalPolicy.clinicalBatchMode !== payload.mode ||
    !(archive ? ['applied', 'complete', 'partial'] : ['applied']).includes(runEvent.status || '') ||
    !runPolicy ||
    runPolicy.mode !== globalPolicy.mode ||
    runPolicy.clinicalBatchMode !== globalPolicy.clinicalBatchMode ||
    runPolicy.revision !== globalPolicy.revision
  ) {
    failPolicyAuthority();
  }

  return { policyRevision: globalPolicy.revision, sourceDate };
};

module.exports = {
  assertRayenClinicalBatchAuthority,
  assertRayenClinicalRunAuthority,
  // Settling the clinical phase must not invalidate durable archive replay. All other
  // policy, census date and execution checks remain identical to clinical enrichment.
  /** @param {RayenClinicalBatchAuthorityInput} input */
  assertCudyrArchiveAuthority: input => assertRayenClinicalBatchAuthority(input, true),
};
