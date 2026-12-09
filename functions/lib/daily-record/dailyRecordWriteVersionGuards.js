const { HttpsError } = require('firebase-functions/v2/https');

/**
 * @param {DailyRecordDoc | JsonRecord | null | undefined} record
 * @returns {number}
 */
const resolveCurrentRevision = record => {
  const meta =
    record?.meta !== null && typeof record?.meta === 'object' && !Array.isArray(record?.meta)
      ? /** @type {JsonRecord} */ (record.meta)
      : null;
  const revision = Number(meta?.revision);
  return Number.isFinite(revision) && revision >= 0 ? revision : 0;
};

/**
 * @param {SyncContractInput | JsonRecord | null | undefined} syncContract
 * @returns {number | undefined}
 */
const resolveBaseRevision = syncContract => {
  const value = syncContract?.baseRevision;
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value.trim())))
    return undefined;
  const revision = Number(value);
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
};

/**
 * @param {{
 *   snapshot: FirestoreDocumentSnapshotLike,
 *   syncContract?: SyncContractInput | JsonRecord | null,
 * }} params
 * @returns {void}
 */
const assertExpectedRevision = ({ snapshot, syncContract }) => {
  const baseRevision = resolveBaseRevision(syncContract);
  if (baseRevision === undefined || !snapshot.exists) {
    return;
  }

  const currentRevision = resolveCurrentRevision(snapshot.data());
  if (currentRevision !== baseRevision) {
    throw new HttpsError(
      'aborted',
      `revision_mismatch: Daily record base revision ${baseRevision} does not match remote revision ${currentRevision}.`
    );
  }
};

/**
 * @param {unknown} value
 * @returns {number}
 */
const toMillis = value => {
  if (!value) return 0;
  if (
    typeof value === 'object' &&
    typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function'
  ) {
    return /** @type {FirestoreTimestampLike} */ (value).toDate().getTime();
  }
  const millis =
    value instanceof Date || typeof value === 'string' || typeof value === 'number'
      ? new Date(value).getTime()
      : Number.NaN;
  return Number.isFinite(millis) ? millis : 0;
};

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
const toIsoTimestamp = value => {
  if (!value) return undefined;
  if (
    typeof value === 'object' &&
    typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function'
  ) {
    return /** @type {FirestoreTimestampLike} */ (value).toDate().toISOString();
  }
  if (typeof value === 'object') {
    const ts = /** @type {{ seconds?: unknown, nanoseconds?: unknown }} */ (value);
    if (typeof ts.seconds === 'number' && Number.isFinite(ts.seconds)) {
      const nanoseconds = typeof ts.nanoseconds === 'number' ? ts.nanoseconds : 0;
      return new Date(ts.seconds * 1000 + Math.floor(nanoseconds / 1e6)).toISOString();
    }
  }
  const millis =
    value instanceof Date || typeof value === 'string' || typeof value === 'number'
      ? new Date(value).getTime()
      : Number.NaN;
  return Number.isFinite(millis) ? new Date(millis).toISOString() : undefined;
};

/**
 * @param {{
 *   snapshot: FirestoreDocumentSnapshotLike,
 *   expectedLastUpdated?: unknown,
 * }} params
 * @returns {void}
 */
const assertExpectedVersion = ({ snapshot, expectedLastUpdated }) => {
  if (!expectedLastUpdated || !snapshot.exists) {
    return;
  }

  const remoteLastUpdated = snapshot.data()?.lastUpdated;
  if (!remoteLastUpdated) {
    return;
  }

  const remoteMillis = toMillis(remoteLastUpdated);
  const expectedMillis = toMillis(expectedLastUpdated);
  if (remoteMillis > expectedMillis) {
    throw new HttpsError(
      'aborted',
      'Daily record changed remotely before the authorized write transaction.'
    );
  }
};

// A local projection's clock is not a remote base. Known mutation ACKs run before this guard.
/**
 * @param {{
 *   snapshot: FirestoreDocumentSnapshotLike,
 *   syncContract?: SyncContractInput | JsonRecord | null,
 *   expectedLastUpdated?: unknown,
 *   requireExactExpectedVersion?: boolean,
 * }} params
 * @returns {void}
 */
const assertVerifiableWriteBase = ({
  snapshot,
  syncContract,
  expectedLastUpdated,
  requireExactExpectedVersion = false,
}) => {
  if (
    !snapshot.exists ||
    (resolveBaseRevision(syncContract) !== undefined && !requireExactExpectedVersion)
  )
    return;
  const remoteVersion = toIsoTimestamp(snapshot.data()?.lastUpdated);
  const expectedVersion = toIsoTimestamp(expectedLastUpdated);
  if (!remoteVersion || !expectedVersion) {
    throw new HttpsError(
      'failed-precondition',
      'base_required: An existing daily record requires a verifiable base version.'
    );
  }
  if (remoteVersion !== expectedVersion) {
    throw new HttpsError(
      'aborted',
      'version_mismatch: Daily record changed from the supplied base version.'
    );
  }
};

/**
 * @param {{
 *   snapshot: FirestoreDocumentSnapshotLike,
 *   expectedLastUpdated?: unknown,
 * }} params
 * @returns {void}
 */
const assertExactExpectedVersion = ({ snapshot, expectedLastUpdated }) => {
  if (!snapshot.exists || !expectedLastUpdated) {
    throw new HttpsError(
      'aborted',
      'Rayen clinical guarded writes require an exact remote version.'
    );
  }
  if (toMillis(snapshot.data()?.lastUpdated) !== toMillis(expectedLastUpdated)) {
    throw new HttpsError(
      'aborted',
      'Daily record changed before the guarded Rayen clinical write.'
    );
  }
};

/**
 * @param {FirestoreTimestampStaticLike} Timestamp
 * @param {unknown} previousLastUpdated
 * @returns {FirestoreTimestampLike}
 */
const resolveMonotonicTimestamp = (Timestamp, previousLastUpdated) => {
  const now = Timestamp.now();
  if (typeof Timestamp.fromMillis !== 'function') return now;
  const nowMs = toMillis(now);
  const previousMs = toMillis(previousLastUpdated);
  return previousMs >= nowMs ? Timestamp.fromMillis(previousMs + 1) : now;
};

module.exports = {
  resolveCurrentRevision,
  resolveMonotonicTimestamp,
  assertExpectedRevision,
  toMillis,
  toIsoTimestamp,
  assertExpectedVersion,
  assertVerifiableWriteBase,
  assertExactExpectedVersion,
};
