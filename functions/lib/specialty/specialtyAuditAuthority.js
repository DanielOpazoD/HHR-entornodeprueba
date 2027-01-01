const { isDeepStrictEqual } = require('node:util');
const {
  SpecialtyDecisionError,
  validExistingMeta,
  getPatient,
} = require('./specialtyDecisionContract');

/**
 * @param {DailyRecordDoc | JsonRecord | null | undefined} record
 * @param {Set<string> | null} [bedIdSet]
 * @returns {DailyRecordPatientDoc[]}
 */
const targets = (record, bedIdSet = null) => {
  /** @type {DailyRecordPatientDoc[]} */
  const entries = [];
  for (const bedId of Object.keys(record?.beds || {})) {
    if (bedIdSet && !bedIdSet.has(bedId)) continue;
    for (const target of ['bed', 'clinicalCrib']) {
      const patient = getPatient(record, bedId, target);
      if (patient?.specialtyAssignment != null) entries.push(patient);
    }
  }
  return entries;
};

/**
 * @param {FirestoreDocumentRefLike} hospitalRef
 * @param {import('./specialtyDecisionContract').SpecialtyAssignmentMeta} meta
 * @returns {FirestoreDocumentRefLike}
 */
const auditRefFor = (hospitalRef, meta) =>
  hospitalRef
    .collection('dailyRecords')
    .doc(meta.recordDate)
    .collection('specialtyDecisions')
    .doc(meta.decisionId);

/**
 * @param {FirestoreTransactionLike} transaction
 * @param {FirestoreDocumentRefLike[]} refs
 * @returns {Promise<FirestoreDocumentSnapshotLike[]>}
 */
const readRefsInTransaction = async (transaction, refs) => {
  if (refs.length === 0) return [];
  if (typeof transaction.getAll === 'function') {
    return transaction.getAll(...refs);
  }
  return Promise.all(refs.map(ref => transaction.get(ref)));
};

/**
 * @param {FirestoreDocumentRefLike} ref
 * @param {string} fallbackKey
 * @returns {string}
 */
const refCacheKey = (ref, fallbackKey) =>
  typeof ref?.path === 'string' && ref.path ? ref.path : fallbackKey;

/**
 * @param {DailyRecordPatientDoc | JsonRecord | null | undefined} patient
 * @param {import('./specialtyDecisionContract').SpecialtyAssignmentMeta} meta
 * @param {FirestoreDocumentSnapshotLike | undefined} snapshot
 * @returns {void}
 */
const assertValidAuditSnapshot = (patient, meta, snapshot) => {
  const audit = snapshot?.exists ? snapshot.data() : null;
  if (
    !audit ||
    audit.recordDate !== meta.recordDate ||
    audit.decisionId !== meta.decisionId ||
    audit.episodeId !== meta.episodeId ||
    audit.value !== patient?.specialty ||
    !isDeepStrictEqual(audit.metadata, meta)
  ) {
    throw new SpecialtyDecisionError('failed-precondition', 'Unverified specialty provenance.');
  }
};

// Direct clients cannot create audit documents. This verifies that provenance
// seen before catalog activation was actually produced by the server.
/**
 * @param {{
 *   transaction: FirestoreTransactionLike,
 *   hospitalRef: FirestoreDocumentRefLike,
 *   patient: DailyRecordPatientDoc | JsonRecord | null | undefined,
 * }} params
 * @returns {Promise<void>}
 */
const assertTrustedSpecialtyPatient = async ({ transaction, hospitalRef, patient }) => {
  const meta = patient?.specialtyAssignment;
  if (!validExistingMeta(meta, patient)) {
    throw new SpecialtyDecisionError('failed-precondition', 'Unverified specialty provenance.');
  }
  const snapshot = await transaction.get(auditRefFor(hospitalRef, meta));
  assertValidAuditSnapshot(patient, meta, snapshot);
};

/**
 * @param {{
 *   transaction: FirestoreTransactionLike,
 *   hospitalRef: FirestoreDocumentRefLike,
 *   records: Array<DailyRecordDoc | JsonRecord | null | undefined>,
 *   verifiedPaths?: Set<string>,
 *   bedIds?: Iterable<string>,
 * }} params
 * @returns {Promise<void>}
 */
const assertTrustedSpecialtyAssignments = async ({
  transaction,
  hospitalRef,
  records,
  verifiedPaths,
  bedIds,
}) => {
  const bedIdSet = bedIds ? new Set(bedIds) : null;
  const patients = records.flatMap(record => targets(record, bedIdSet));
  if (patients.length === 0) return;

  /** @type {Array<{ patient: DailyRecordPatientDoc, meta: import('./specialtyDecisionContract').SpecialtyAssignmentMeta, key: string }>} */
  const checks = [];
  /** @type {Map<string, FirestoreDocumentRefLike>} */
  const uniqueRefs = new Map();

  for (const patient of patients) {
    const meta = patient?.specialtyAssignment;
    if (!validExistingMeta(meta, patient)) {
      throw new SpecialtyDecisionError('failed-precondition', 'Unverified specialty provenance.');
    }
    const ref = auditRefFor(hospitalRef, meta);
    const key = refCacheKey(ref, `${meta.recordDate}/${meta.decisionId}`);
    if (verifiedPaths?.has(key)) continue;
    checks.push({ patient, meta, key });
    if (!uniqueRefs.has(key)) {
      uniqueRefs.set(key, ref);
    }
  }

  if (checks.length === 0) return;
  const keys = [...uniqueRefs.keys()];
  const snapshots = await readRefsInTransaction(transaction, [...uniqueRefs.values()]);
  /** @type {Map<string, FirestoreDocumentSnapshotLike | undefined>} */
  const snapshotByKey = new Map(keys.map((key, index) => [key, snapshots[index]]));

  for (const { patient, meta, key } of checks) {
    assertValidAuditSnapshot(patient, meta, snapshotByKey.get(key));
  }
  if (verifiedPaths) {
    for (const key of keys) verifiedPaths.add(key);
  }
};

/**
 * @param {{
 *   transaction: FirestoreTransactionLike,
 *   docRef: FirestoreDocumentRefLike,
 *   decisions: Array<{ decisionId: string }>,
 * }} params
 * @returns {Promise<void>}
 */
const assertUnusedSpecialtyDecisionIds = async ({ transaction, docRef, decisions }) => {
  if (decisions.length === 0) return;
  /** @type {Map<string, FirestoreDocumentRefLike>} */
  const uniqueRefs = new Map();
  for (const decision of decisions) {
    const ref = docRef.collection('specialtyDecisions').doc(decision.decisionId);
    const key = refCacheKey(ref, decision.decisionId);
    if (!uniqueRefs.has(key)) {
      uniqueRefs.set(key, ref);
    }
  }
  const snapshots = await readRefsInTransaction(transaction, [...uniqueRefs.values()]);
  if (snapshots.some(snapshot => snapshot.exists)) {
    throw new SpecialtyDecisionError('aborted', 'Specialty decision ID was already used.');
  }
};

module.exports = {
  assertTrustedSpecialtyPatient,
  assertTrustedSpecialtyAssignments,
  assertUnusedSpecialtyDecisionIds,
};
