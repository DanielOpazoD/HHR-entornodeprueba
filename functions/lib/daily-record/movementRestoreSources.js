const { isDeepStrictEqual } = require('node:util');
const { RAYEN_CLINICAL_FIELDS } = require('../generated/sharedDailyRecordContracts.cjs');
/** @typedef {'discharges' | 'transfers' | 'cma'} MovementListKey */
/**
 * @typedef {JsonRecord & {
 *   id?: unknown,
 *   bedId?: unknown,
 *   isNested?: unknown,
 *   deletedAt?: unknown,
 *   movementDate?: unknown,
 *   time?: unknown,
 *   originalData?: DailyRecordPatientDoc | null,
 * }} MovementEntryDoc
 */

/**
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {unknown} value
 * @returns {string}
 */
const text = value => (typeof value === 'string' ? value.trim() : '');

const { HttpsError } = require('firebase-functions/v2/https');
/**
 * @param {unknown} movement
 * @returns {JsonRecord}
 */
const immutableMovement = movement =>
  Object.fromEntries(
    Object.entries(isRecord(movement) ? movement : {}).filter(
      ([key]) => !['deletedAt', 'deletedBy', 'deletedReason'].includes(key)
    )
  );
/**
 * @param {unknown} stored
 * @param {unknown} incoming
 * @returns {boolean}
 */
const isUnchangedMovement = (stored, incoming) =>
  isDeepStrictEqual(immutableMovement(stored), immutableMovement(incoming));
/**
 * @param {unknown} value
 * @returns {string}
 */
const document = value =>
  text(value)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');

/**
 * @param {DailyRecordDoc | JsonRecord | null | undefined} remote
 * @param {DailyRecordDoc | JsonRecord | null | undefined} candidate
 * @param {MovementEntryDoc} movement
 * @param {DailyRecordPatientDoc} source
 * @param {DailyRecordPatientDoc | null | undefined} parent
 * @param {MovementListKey} list
 * @returns {void}
 */
const assertRestoredParent = (remote, candidate, movement, source, parent, list) => {
  if (!isDeepStrictEqual(source, parent?.clinicalCrib)) {
    throw new HttpsError(
      'failed-precondition',
      'La cuna restaurada debe conservar los datos originales del egreso.'
    );
  }
  const maternalDocument = document(source.neonatalMaternalRut);
  const remoteList = Array.isArray(remote?.[list])
    ? /** @type {MovementEntryDoc[]} */ (remote[list])
    : [];
  const candidateList = Array.isArray(candidate?.[list])
    ? /** @type {MovementEntryDoc[]} */ (candidate[list])
    : [];
  const parents = remoteList.filter(
    item =>
      !item.isNested &&
      item.bedId === movement.bedId &&
      Boolean(text(movement.movementDate)) &&
      item.movementDate === movement.movementDate &&
      Boolean(text(movement.time)) &&
      item.time === movement.time &&
      Boolean(maternalDocument) &&
      document(item.originalData?.rut) === maternalDocument &&
      Boolean(text(item.originalData?.clinicalEpisodeId))
  );
  const original = parents.length === 1 ? (parents[0] ?? null) : null;
  const remoteBeds = isRecord(remote?.beds)
    ? /** @type {Record<string, DailyRecordPatientDoc | undefined>} */ (remote.beds)
    : null;
  const bedId = typeof movement.bedId === 'string' ? movement.bedId : '';
  const previousParent = bedId ? remoteBeds?.[bedId] : undefined;
  const consumedParent =
    original &&
    candidateList.some(
      item =>
        item.id === original.id &&
        Boolean(text(item.deletedAt)) &&
        !original.deletedAt &&
        isUnchangedMovement(original, item)
    );
  const sameParent =
    original &&
    text(parent?.clinicalEpisodeId) === text(original.originalData?.clinicalEpisodeId) &&
    document(parent?.rut) === maternalDocument;
  const previousMatches = text(previousParent?.clinicalEpisodeId)
    ? text(previousParent?.clinicalEpisodeId) === text(parent?.clinicalEpisodeId)
    : !text(previousParent?.patientName) && consumedParent;
  if (!sameParent || !previousMatches) {
    throw new HttpsError(
      'failed-precondition',
      'No se pudo confirmar la madre original de la cuna al restaurar el egreso.'
    );
  }
};

// Only a stored, active movement consumed by this same mutation may provide
// restoration authority. Client snapshots are never used as the source.
/**
 * @param {DailyRecordDoc | JsonRecord | null | undefined} remote
 * @param {DailyRecordDoc | JsonRecord | null | undefined} candidate
 * @returns {{ beds: Record<string, DailyRecordPatientDoc> }}
 */
const movementRestoreRecord = (remote, candidate) => {
  /** @type {Map<string, Array<{ bedId: string, nested: boolean, source: DailyRecordPatientDoc }>>} */
  const matches = new Map();
  const candidateBeds = isRecord(candidate?.beds)
    ? /** @type {Record<string, DailyRecordPatientDoc | undefined>} */ (candidate.beds)
    : null;
  const remoteBeds = isRecord(remote?.beds)
    ? /** @type {Record<string, DailyRecordPatientDoc | undefined>} */ (remote.beds)
    : null;
  for (const list of /** @type {readonly MovementListKey[]} */ ([
    'discharges',
    'transfers',
    'cma',
  ])) {
    const remoteList = Array.isArray(remote?.[list])
      ? /** @type {MovementEntryDoc[]} */ (remote[list])
      : [];
    const candidateList = Array.isArray(candidate?.[list])
      ? /** @type {MovementEntryDoc[]} */ (candidate[list])
      : [];
    for (const movement of remoteList) {
      if (
        !text(movement.id) ||
        movement.deletedAt ||
        typeof movement.bedId !== 'string' ||
        !movement.bedId.trim()
      )
        continue;
      const bedId = movement.bedId;
      const consumed = candidateList.filter(item => item.id === movement.id);
      const consumedMovement = consumed[0];
      if (
        consumed.length !== 1 ||
        !consumedMovement ||
        !text(consumedMovement.deletedAt) ||
        !isUnchangedMovement(movement, consumedMovement)
      )
        continue;
      const source = isRecord(movement.originalData)
        ? /** @type {DailyRecordPatientDoc} */ (movement.originalData)
        : null;
      const nested = movement.isNested === true;
      const bed = candidateBeds?.[bedId];
      const patient = nested ? bed?.clinicalCrib : bed;
      const remoteBed = remoteBeds?.[bedId];
      const remotePatient = nested ? remoteBed?.clinicalCrib : remoteBed;
      if (text(remotePatient?.patientName) || text(remotePatient?.clinicalEpisodeId)) continue;
      if (
        !source ||
        !text(source.clinicalEpisodeId) ||
        !patient ||
        ['clinicalEpisodeId', 'patientName', 'rut', 'admissionDate', 'admissionTime'].some(
          key => text(source[key]) !== text(patient[key])
        )
      )
        continue;
      if (
        !nested &&
        Object.keys(source).some(
          key =>
            key !== 'clinicalCrib' &&
            !RAYEN_CLINICAL_FIELDS.includes(key) &&
            !isDeepStrictEqual(source[key], patient[key])
        )
      ) {
        throw new HttpsError(
          'failed-precondition',
          'El paciente restaurado debe conservar los datos originales del egreso.'
        );
      }
      if (nested) assertRestoredParent(remote, candidate, movement, source, bed, list);
      const key = `${bedId}:${nested ? 'crib' : 'bed'}`;
      matches.set(key, [...(matches.get(key) || []), { bedId, nested, source }]);
    }
  }
  /** @type {Record<string, DailyRecordPatientDoc>} */
  const beds = {};
  for (const entries of matches.values()) {
    const entry = entries[0];
    if (entries.length !== 1 || !entry) continue;
    const { bedId, nested, source } = entry;
    beds[bedId] = nested
      ? { ...beds[bedId], clinicalCrib: source }
      : { ...source, clinicalCrib: beds[bedId]?.clinicalCrib };
  }
  return { beds };
};
module.exports = { movementRestoreRecord };
