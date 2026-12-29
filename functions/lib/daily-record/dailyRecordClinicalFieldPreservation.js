const { movementRestoreRecord } = require('./movementRestoreSources');
const { isAdminRole } = require('../auth/rolePredicates');
// Fuente de verdad: el CONTRATO ÚNICO de autoridad, compartido con el cliente.
const {
  RAYEN_MANUALLY_MANAGED_DEVICE_FIELDS,
  RAYEN_BATCH_ONLY_CLINICAL_FIELDS,
  RAYEN_CLINICAL_FIELDS,
} = require('../generated/sharedDailyRecordContracts.cjs');
const { FORBIDDEN_PATCH_PATH_SEGMENTS } = require('./dailyRecordWriteRequest');
const { clonePlainValue, isPlainObject } = require('../runtime/plainValue');
const { setValueAtPath } = require('./dailyRecordWriteRecordState');

/**
 * @param {JsonRecord | null | undefined} patient
 * @param {boolean} clinicalCrib
 * @returns {string | null}
 */
const episodeKey = (patient, clinicalCrib) => {
  const clinicalEpisodeId = String(patient?.clinicalEpisodeId || '').trim();
  return clinicalEpisodeId ? `${clinicalCrib ? 'crib' : 'patient'}:${clinicalEpisodeId}` : null;
};

/**
 * @param {JsonRecord | null | undefined} patient
 * @returns {string | null}
 */
const rawEpisodeId = patient => {
  const clinicalEpisodeId = String(patient?.clinicalEpisodeId || '').trim();
  return clinicalEpisodeId || null;
};

/**
 * @param {JsonRecord | null | undefined} record
 * @returns {{ bySlot: Map<string, JsonRecord>, byEpisode: Map<string, JsonRecord | null> }}
 */
const collectRemotePatients = record => {
  /** @type {Map<string, JsonRecord>} */
  const bySlot = new Map();
  /** @type {Map<string, JsonRecord | null>} */
  const byEpisode = new Map();
  /** @param {JsonRecord} patient @param {boolean} isCrib */
  const register = (patient, isCrib) => {
    const slotKey = episodeKey(patient, isCrib);
    if (slotKey) bySlot.set(slotKey, patient);
    const epId = rawEpisodeId(patient);
    if (epId) {
      byEpisode.set(epId, byEpisode.has(epId) ? null : patient);
    }
  };
  Object.values(isPlainObject(record?.beds) ? record.beds : {}).forEach(bed => {
    if (!isPlainObject(bed)) return;
    register(bed, false);
    if (isPlainObject(bed.clinicalCrib)) {
      register(bed.clinicalCrib, true);
    }
  });
  return { bySlot, byEpisode };
};

/**
 * Verified manual `ep_...` crib episode explicitly adopted into `patient.clinicalEpisodeId`.
 * @param {JsonRecord | null | undefined} patient
 * @returns {string | null}
 */
const verifiedAdoptedManualEpisodeId = patient => {
  const decision = isPlainObject(patient?.neonatalPlacementDecision)
    ? patient.neonatalPlacementDecision
    : null;
  const adopted = String(decision?.adoptedManualEpisodeId || '').trim();
  const currentId = String(patient?.clinicalEpisodeId || '').trim();
  const decisionId = String(decision?.clinicalEpisodeId || '').trim();
  if (!adopted || !adopted.startsWith('ep_') || !currentId || decisionId !== currentId) {
    return null;
  }
  return adopted;
};

/**
 * @template {JsonRecord} T
 * @param {T} incomingPatient
 * @param {{ bySlot: Map<string, JsonRecord>, byEpisode: Map<string, JsonRecord | null> }} remotePatients
 * @param {boolean} clinicalCrib
 * @param {readonly string[]} fields
 * @returns {T}
 */
const preservePatientClinicalFields = (incomingPatient, remotePatients, clinicalCrib, fields) => {
  if (!isPlainObject(incomingPatient)) return incomingPatient;
  /** @type {JsonRecord} */
  const nextPatient = clonePlainValue(incomingPatient);
  const key = episodeKey(incomingPatient, clinicalCrib);
  const epId = rawEpisodeId(incomingPatient);
  const adoptedEpId = verifiedAdoptedManualEpisodeId(incomingPatient);
  const adoptedRemote = adoptedEpId
    ? (remotePatients.bySlot.get(`${clinicalCrib ? 'crib' : 'patient'}:${adoptedEpId}`) ??
        remotePatients.byEpisode.get(adoptedEpId)) ||
      null
    : null;
  const safeAdoptedRemote =
    adoptedRemote && !String(adoptedRemote.rut || '').trim() ? adoptedRemote : null;
  // Exact slot match wins; fall back to unambiguous episode match (for crib <-> principal
  // promotions) or a verified manual `ep_` crib adoption so server-preserved clinical fields
  // (devices, vital signs, evaluation scores) are never lost.
  const remotePatient =
    (key ? remotePatients.bySlot.get(key) : null) ??
    (epId ? remotePatients.byEpisode.get(epId) : null) ??
    safeAdoptedRemote;

  fields.forEach(field => {
    if (remotePatient && Object.prototype.hasOwnProperty.call(remotePatient, field)) {
      nextPatient[field] = clonePlainValue(remotePatient[field]);
    } else {
      delete nextPatient[field];
    }
  });

  return /** @type {T} */ (nextPatient);
};

const MANUAL_DEVICE_FIELDS = new Set(RAYEN_MANUALLY_MANAGED_DEVICE_FIELDS);

// The value at a dot path, through own properties only: a segment never reaches a prototype.
/**
 * @param {unknown} record
 * @param {string[]} parts
 * @returns {unknown}
 */
const ownValueAtPath = (record, parts) =>
  parts.reduce(
    /**
     * @param {unknown} node
     * @param {string} key
     * @returns {unknown}
     */
    (node, key) =>
      isPlainObject(node) && Object.prototype.hasOwnProperty.call(node, key)
        ? node[key]
        : undefined,
    record
  );

// A device path the save names (`beds.<bed>.<device field>[...]`, also under `clinicalCrib`)
// writes the incoming value at exactly that path, with the setter the patch callable applies its
// paths with: sibling entries the path does not name keep the stored value. It never creates a bed
// or crib, and a path with a forbidden segment has no effect.
/**
 * @param {JsonRecord} nextRecord
 * @param {JsonRecord} incomingRecord
 * @param {string} path
 * @returns {void}
 */
const applyNamedDevicePath = (nextRecord, incomingRecord, path) => {
  const parts = String(path)
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);
  if (parts[0] !== 'beds' || !parts[1]) return;
  if (parts.some(part => FORBIDDEN_PATCH_PATH_SEGMENTS.has(part))) return;
  const fieldIndex = parts[2] === 'clinicalCrib' ? 3 : 2;
  const field = parts[fieldIndex];
  if (!field || !MANUAL_DEVICE_FIELDS.has(field)) return;
  if (!isPlainObject(ownValueAtPath(nextRecord, parts.slice(0, fieldIndex)))) return;
  setValueAtPath(nextRecord, parts.join('.'), ownValueAtPath(incomingRecord, parts));
};

/**
 * Full-record saves remain responsible for census structure, but never for fields owned by the
 * authoritative Rayen clinical batch. Matching by episode (not bed) preserves data across moves.
 * Devices are the one exception nurses also manage by hand: each device path a save names as its
 * own change (`editedPaths`, from its sync contract) takes the incoming value at exactly that path,
 * as the patch callable writes it online. The queue publishes an offline edit as a full save, so
 * without this the edit was replaced by the stored devices and acknowledged as saved (SAVE-01).
 *
 * @param {{
 *   remoteRecord: DailyRecordDoc,
 *   incomingRecord: DailyRecordDoc,
 *   fields?: readonly string[],
 *   editedPaths?: string[],
 * }} params
 * @returns {DailyRecordDoc}
 */
const preserveRayenClinicalFields = ({
  remoteRecord,
  incomingRecord,
  fields,
  editedPaths = [],
}) => {
  const preservedFields = Array.isArray(fields) && fields.length ? fields : RAYEN_CLINICAL_FIELDS;
  const nextRecord = clonePlainValue(incomingRecord);
  const restoredRemote = collectRemotePatients(movementRestoreRecord(remoteRecord, incomingRecord));
  const currentRemote = collectRemotePatients(remoteRecord);
  const byEpisode = new Map(restoredRemote.byEpisode);
  currentRemote.byEpisode.forEach((value, epId) => {
    byEpisode.set(epId, value);
  });
  const remotePatients = {
    bySlot: new Map([...restoredRemote.bySlot, ...currentRemote.bySlot]),
    byEpisode,
  };
  /** @type {Record<string, DailyRecordPatientDoc | undefined>} */
  const incomingBeds = isPlainObject(nextRecord?.beds) ? nextRecord.beds : {};

  Object.entries(incomingBeds).forEach(([bedId, bed]) => {
    if (!isPlainObject(bed)) return;
    const nextBed = preservePatientClinicalFields(bed, remotePatients, false, preservedFields);
    if (isPlainObject(bed.clinicalCrib)) {
      nextBed.clinicalCrib = preservePatientClinicalFields(
        bed.clinicalCrib,
        remotePatients,
        true,
        preservedFields
      );
    }
    incomingBeds[bedId] = nextBed;
  });

  nextRecord.beds = incomingBeds;
  editedPaths.forEach(path => applyNamedDevicePath(nextRecord, incomingRecord, path));
  return nextRecord;
};

/**
 * @param {FirestoreDocumentSnapshotLike | null | undefined} policySnapshot
 * @returns {boolean}
 */
const isRayenClinicalWriteFenceActive = policySnapshot => {
  if (!policySnapshot?.exists) return false;
  const policy = policySnapshot.data?.() || {};
  return policy.schemaVersion === 2;
};

const BACKUP_RESTORE_ORIGIN = 'backup_restore';

/**
 * The fence protects clinical fields that already live in the authoritative remote day. When an
 * administrator restores a backup into a day that no longer exists there is nothing remote to
 * protect: stripping the fields would silently discard the only surviving copy of the vitals,
 * devices and scales. Every other create path (blank day, copy from previous day, nurse writes)
 * keeps the fence so the Rayen batch remains the single clinical authority.
 *
 * @param {{
 *   snapshot: FirestoreDocumentSnapshotLike | null | undefined,
 *   origin: string,
 *   role: string | null | undefined,
 * }} params
 * @returns {boolean}
 */
const isAdminBackupRestoreOfMissingDay = ({ snapshot, origin, role }) =>
  snapshot?.exists !== true && origin === BACKUP_RESTORE_ORIGIN && isAdminRole(role);

/**
 * @param {{
 *   policySnapshot: FirestoreDocumentSnapshotLike | null | undefined,
 *   snapshot: FirestoreDocumentSnapshotLike | null | undefined,
 *   origin: string,
 *   role: string | null | undefined,
 * }} params
 * @returns {boolean}
 */
const shouldPreserveRayenClinicalFields = ({ policySnapshot, snapshot, origin, role }) =>
  isRayenClinicalWriteFenceActive(policySnapshot) &&
  !isAdminBackupRestoreOfMissingDay({ snapshot, origin, role });

module.exports = {
  BACKUP_RESTORE_ORIGIN,
  isAdminBackupRestoreOfMissingDay,
  shouldPreserveRayenClinicalFields,
  RAYEN_CLINICAL_FIELDS,
  RAYEN_BATCH_ONLY_CLINICAL_FIELDS,
  RAYEN_MANUALLY_MANAGED_DEVICE_FIELDS,
  isRayenClinicalWriteFenceActive,
  preserveRayenClinicalFields,
  verifiedAdoptedManualEpisodeId,
};
