// Plain day-field concurrency helpers (SAVE-02): value comparison, 3-way movement list merge,
// and active movement lineage conflict detection.
const { clonePlainValue, isPlainObject, readValueAtPath } = require('../runtime/plainValue');
const { toIsoTimestamp } = require('./dailyRecordWriteVersionGuards');

const MOVEMENT_FIELDS = new Set(['discharges', 'transfers', 'cma']);
const MOVEMENT_CLASSIFICATION_BY_KEY = {
  discharges: 'discharge',
  transfers: 'transfer',
  cma: 'cma',
};
const STAFFING_PATH =
  /^(nurses|nurseName|nursesDayShift|nursesNightShift|tensDayShift|tensNightShift|staffingDetailsV1)(\.|$)/;
const EMPTY_STRING_DEFAULT_PATHS = new Set([
  'handoffNovedadesDayShift',
  'handoffNovedadesNightShift',
  'handoffNightChecklist.conteoNoControladosProximaFecha',
]);
const EMPTY_ARRAY_DEFAULT_PATHS = new Set([
  'discharges',
  'transfers',
  'cma',
  'activeExtraBeds',
  'handoffNightReceives',
  'rayenSyncHistory',
  'rayenBedCollisionResolutions',
]);
const EMPTY_OBJECT_DEFAULT_PATHS = new Set([
  'handoffSharedChecklist',
  'handoffDayChecklist',
  'handoffNightChecklist',
]);

/**
 * @param {string} path
 * @returns {boolean}
 */
const isBedTreePath = path =>
  path === 'beds' ||
  path.startsWith('beds.') ||
  path === 'bedTypeOverrides' ||
  path.startsWith('bedTypeOverrides.');

/**
 * @param {string} path
 * @returns {boolean}
 */
const isStaffingPatchPath = path => STAFFING_PATH.test(path);

/**
 * @param {string} path
 * @returns {boolean}
 */
const isMovementRootPath = path => MOVEMENT_FIELDS.has(path);

/**
 * @param {JsonRecord} patch
 * @returns {boolean}
 */
const isMovementReclassificationPatch = patch => {
  const roots = new Set(
    Object.keys(patch)
      .map(path => path.split('.')[0] || '')
      .filter(root => MOVEMENT_FIELDS.has(root))
  );
  return roots.size >= 2;
};

/**
 * Ordinary day-level patch eligible for per-field / per-movement-ID SAVE-02 reconciliation
 * (excludes bed tree, staffing, and multi-list movement reclassifications).
 *
 * @param {JsonRecord} patch
 * @returns {boolean}
 */
const isPlainDayFieldPatch = patch => {
  const paths = Object.keys(patch);
  if (paths.length === 0) return false;
  if (paths.some(path => isBedTreePath(path) || isStaffingPatchPath(path))) return false;
  return !isMovementReclassificationPatch(patch);
};

/**
 * @param {unknown} value
 * @returns {boolean}
 */
const isJsonNullScalar = value =>
  value === null || (typeof value === 'number' && !Number.isFinite(value));

/**
 * @param {unknown} value
 * @returns {boolean}
 */
const isOmittedInJsonObject = value =>
  value === undefined || typeof value === 'function' || typeof value === 'symbol';

/**
 * @param {unknown} left
 * @param {unknown} right
 * @param {boolean} inArray
 * @returns {boolean}
 */
const isComparableEqual = (left, right, inArray) => {
  if (left === right) return true;

  const leftIsNull = isJsonNullScalar(left) || (inArray && isOmittedInJsonObject(left));
  const rightIsNull = isJsonNullScalar(right) || (inArray && isOmittedInJsonObject(right));
  if (leftIsNull || rightIsNull) return leftIsNull && rightIsNull;

  if (!inArray && isOmittedInJsonObject(left) && isOmittedInJsonObject(right)) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }

  const leftIsArray = Array.isArray(left);
  if (leftIsArray !== Array.isArray(right)) return false;
  if (leftIsArray) {
    const rightArr = /** @type {unknown[]} */ (right);
    if (left.length !== rightArr.length) return false;
    for (let i = 0; i < left.length; i += 1) {
      if (!isComparableEqual(left[i], rightArr[i], true)) return false;
    }
    return true;
  }

  const leftObj = /** @type {JsonRecord} */ (left);
  const rightObj = /** @type {JsonRecord} */ (right);
  for (const key of Object.keys(leftObj)) {
    const leftVal = leftObj[key];
    if (isOmittedInJsonObject(leftVal)) continue;
    if (!Object.prototype.propertyIsEnumerable.call(rightObj, key)) return false;
    const rightVal = rightObj[key];
    if (isOmittedInJsonObject(rightVal)) return false;
    if (!isComparableEqual(leftVal, rightVal, false)) return false;
  }
  for (const key of Object.keys(rightObj)) {
    if (isOmittedInJsonObject(rightObj[key])) continue;
    if (
      !Object.prototype.propertyIsEnumerable.call(leftObj, key) ||
      isOmittedInJsonObject(leftObj[key])
    ) {
      return false;
    }
  }
  return true;
};

/**
 * Key order and omitted undefined object entries do not change a value.
 *
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
const hasSameComparableValue = (left, right) => isComparableEqual(left, right, false);

/**
 * Compare every requested patch path against raw stored values (before hydration defaults).
 *
 * @param {unknown} source
 * @param {JsonRecord} patch
 * @returns {boolean}
 */
const hasSameValuesAtPaths = (source, patch) => {
  const entries = Object.entries(patch);
  if (entries.length === 0) return false;
  return entries.every(([path, expected]) =>
    hasSameComparableValue(readValueAtPath(source, path), expected)
  );
};

const MOVEMENT_DEFAULT_EMPTY_STRING_FIELDS = {
  discharges: ['bedName', 'bedId', 'bedType', 'patientName', 'rut', 'diagnosis', 'time'],
  transfers: [
    'bedName',
    'bedId',
    'bedType',
    'patientName',
    'rut',
    'diagnosis',
    'time',
    'evacuationMethod',
    'receivingCenter',
  ],
  cma: ['bedName', 'patientName', 'rut', 'age', 'diagnosis', 'specialty'],
};

/**
 * Strips explicit null/undefined properties recursively inside plain objects (matching client
 * read normalization where Firestore nulls hydrate to undefined), while preserving array slots.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
const stripNullObjectProperties = value => {
  if (Array.isArray(value)) {
    return value.map(item => (item === undefined ? null : stripNullObjectProperties(item)));
  }
  if (
    value instanceof Date ||
    (value !== null &&
      typeof value === 'object' &&
      (typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function' ||
        typeof (/** @type {{ seconds?: unknown }} */ (value).seconds) === 'number'))
  ) {
    return toIsoTimestamp(value) ?? null;
  }
  if (isPlainObject(value)) {
    /** @type {JsonRecord} */
    const normalized = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === null || entry === undefined) continue;
      normalized[key] = stripNullObjectProperties(entry);
    }
    return normalized;
  }
  return value;
};

const PATIENT_DEFAULT_EMPTY_STRING_FIELDS = [
  'bedId',
  'patientName',
  'firstName',
  'lastName',
  'secondLastName',
  'rut',
  'age',
  'pathology',
  'specialty',
  'status',
  'admissionDate',
  'admissionTime',
];
const PATIENT_DEFAULT_FALSE_FIELDS = [
  'isBlocked',
  'hasCompanionCrib',
  'surgicalComplication',
  'isUPC',
];
const PATIENT_EMPTY_STRING_TO_UNDEFINED_FIELDS = [
  'documentType',
  'biologicalSex',
  'insurance',
  'admissionOrigin',
  'origin',
  'ginecobstetriciaType',
  'deliveryRoute',
  'deliveryCesareanLabor',
];

/**
 * Matches `resolveLegacyNameParts` from `src/utils/legacyNameParts.ts` for read-hydrated
 * `originalData` comparison parity.
 *
 * @param {string} patientName
 * @returns {{ firstName: string, lastName: string, secondLastName: string }}
 */
const resolveLegacyNameParts = patientName => {
  const normalizedName = patientName.trim().replace(/\s+/g, ' ');
  if (!normalizedName) {
    return { firstName: '', lastName: '', secondLastName: '' };
  }
  const segments = normalizedName.split(' ');
  const first = segments[0] || '';
  const second = segments[1] || '';
  if (segments.length === 1) return { firstName: first, lastName: '', secondLastName: '' };
  if (segments.length === 2) return { firstName: first, lastName: second, secondLastName: '' };
  return {
    firstName: segments.slice(0, -2).join(' '),
    lastName: segments[segments.length - 2] || '',
    secondLastName: segments[segments.length - 1] || '',
  };
};

/**
 * Aligns a raw Firestore `originalData` (PatientData) snapshot with `PatientDataSchema` read
 * defaults for equality comparison only.
 *
 * @param {JsonRecord} rawPatient
 * @returns {JsonRecord}
 */
const normalizePatientSnapshotForComparison = rawPatient => {
  /** @type {JsonRecord} */
  const copy = { ...rawPatient };
  for (const field of PATIENT_EMPTY_STRING_TO_UNDEFINED_FIELDS) {
    if (copy[field] === '') delete copy[field];
  }
  for (const field of PATIENT_DEFAULT_EMPTY_STRING_FIELDS) {
    if (copy[field] === undefined) copy[field] = '';
  }
  for (const field of PATIENT_DEFAULT_FALSE_FIELDS) {
    if (copy[field] === undefined) copy[field] = false;
  }
  if (copy.bedMode === undefined) copy.bedMode = 'Cama';
  if (copy.hasWristband === undefined) copy.hasWristband = true;
  if (copy.devices === undefined) copy.devices = [];
  if (copy.clinicalEvents === undefined) copy.clinicalEvents = [];
  if (typeof copy.specialty === 'string') {
    const trimmed = copy.specialty.trim();
    copy.specialty =
      trimmed === 'Ginecología' || trimmed === 'Obstetricia' ? 'Ginecobstetricia' : trimmed;
  }
  if (isPlainObject(copy.transferPaperwork) && Object.keys(copy.transferPaperwork).length === 0) {
    delete copy.transferPaperwork;
  }
  if (isPlainObject(copy.deviceDetails) && Object.keys(copy.deviceDetails).length === 0) {
    delete copy.deviceDetails;
  }
  if (copy.identityStatus === undefined) {
    const rut = typeof copy.rut === 'string' ? copy.rut.trim() : '';
    copy.identityStatus = copy.bedMode === 'Cuna' && !rut ? 'provisional' : 'official';
  }
  const hasNameParts = Boolean(
    (typeof copy.firstName === 'string' && copy.firstName.trim()) ||
    (typeof copy.lastName === 'string' && copy.lastName.trim()) ||
    (typeof copy.secondLastName === 'string' && copy.secondLastName.trim())
  );
  if (!hasNameParts && typeof copy.patientName === 'string' && copy.patientName.trim()) {
    Object.assign(copy, resolveLegacyNameParts(copy.patientName));
  }
  if (isPlainObject(copy.clinicalCrib)) {
    copy.clinicalCrib = normalizePatientSnapshotForComparison(copy.clinicalCrib);
  }
  return copy;
};

/**
 * Normalizes a movement row for equality comparison only (never mutates stored/incoming values),
 * aligning raw Firestore documents (which may store optional `null` fields or omit schema defaults)
 * with client-hydrated `DailyRecordSchema` movement rows (including nested `originalData`).
 *
 * @param {unknown} item
 * @param {string | undefined} movementKey
 * @returns {unknown}
 */
const normalizeMovementItemForComparison = (item, movementKey) => {
  if (item === undefined || item === null) return undefined;
  const cleaned = stripNullObjectProperties(item);
  if (!isPlainObject(cleaned)) return cleaned;
  const copy = /** @type {JsonRecord} */ ({ ...cleaned });
  if (movementKey === 'discharges' || movementKey === 'transfers' || movementKey === 'cma') {
    for (const field of MOVEMENT_DEFAULT_EMPTY_STRING_FIELDS[movementKey]) {
      if (copy[field] === undefined) copy[field] = '';
    }
    if (movementKey === 'discharges' && copy.status === undefined) {
      copy.status = 'Vivo';
    }
    if (movementKey === 'cma') {
      if (typeof copy.specialty === 'string') copy.specialty = copy.specialty.trim();
      if (copy.interventionType === undefined) {
        copy.interventionType = 'Cirugía Mayor Ambulatoria';
      }
    }
    if (
      movementKey === 'transfers' &&
      isPlainObject(copy.paperwork) &&
      Object.keys(copy.paperwork).length === 0
    ) {
      delete copy.paperwork;
    }
  }
  if (isPlainObject(copy.originalData)) {
    copy.originalData = normalizePatientSnapshotForComparison(copy.originalData);
  }
  return copy;
};

/**
 * @param {unknown} left
 * @param {unknown} right
 * @param {string | undefined} movementKey
 * @returns {boolean}
 */
const hasSameMovementItem = (left, right, movementKey) =>
  hasSameComparableValue(
    normalizeMovementItemForComparison(left, movementKey),
    normalizeMovementItemForComparison(right, movementKey)
  );

/**
 * @param {unknown} leftRaw
 * @param {unknown} rightRaw
 * @param {string} movementKey
 * @returns {boolean}
 */
const hasSameMovementList = (leftRaw, rightRaw, movementKey) => {
  const left = leftRaw == null ? [] : Array.isArray(leftRaw) ? leftRaw : null;
  const right = rightRaw == null ? [] : Array.isArray(rightRaw) ? rightRaw : null;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((item, index) => hasSameMovementItem(item, right[index], movementKey));
};

/**
 * Whether `baseValue` matches an unset Firestore field via its hydrated empty default, or
 * matches a stored movement list after aligning read-side null/default normalization.
 *
 * @param {unknown} storedValue
 * @param {unknown} baseValue
 * @param {string} path
 * @returns {boolean}
 */
const matchesBaseValue = (storedValue, baseValue, path) => {
  if (hasSameComparableValue(storedValue, baseValue)) return true;
  if (MOVEMENT_FIELDS.has(path) && hasSameMovementList(storedValue, baseValue, path)) return true;
  if (storedValue !== undefined && storedValue !== null) return false;
  if (EMPTY_STRING_DEFAULT_PATHS.has(path) || path.startsWith('handoffSharedChecklist.')) {
    return baseValue === '' || baseValue === undefined || baseValue === null;
  }
  if (EMPTY_ARRAY_DEFAULT_PATHS.has(path)) {
    return (
      (Array.isArray(baseValue) && baseValue.length === 0) ||
      baseValue === undefined ||
      baseValue === null
    );
  }
  if (EMPTY_OBJECT_DEFAULT_PATHS.has(path)) {
    return (
      (isPlainObject(baseValue) && Object.keys(baseValue).length === 0) ||
      baseValue === undefined ||
      baseValue === null
    );
  }
  if (path.startsWith('handoffDayChecklist.') || path.startsWith('handoffNightChecklist.')) {
    return baseValue === false || baseValue === undefined || baseValue === null;
  }
  return false;
};

/**
 * @param {unknown} raw
 * @returns {Map<string, JsonRecord> | null}
 */
const indexMovementsByExplicitId = raw => {
  const items = raw == null ? [] : Array.isArray(raw) ? raw : null;
  if (!items) return null;
  /** @type {Map<string, JsonRecord>} */
  const byId = new Map();
  for (const item of items) {
    if (!isPlainObject(item) || !Object.prototype.hasOwnProperty.call(item, 'id')) {
      return null;
    }
    const rawId = item.id;
    const id =
      typeof rawId === 'string'
        ? rawId.trim()
        : typeof rawId === 'number' && Number.isFinite(rawId)
          ? String(rawId)
          : '';
    if (!id || byId.has(id)) return null;
    byId.set(id, item);
  }
  return byId;
};

/**
 * Three-way per-item reconciliation for movement lists (`discharges`, `transfers`, `cma`).
 * Returns `null` when both writers changed the same movement ID differently or an ID is missing.
 *
 * @param {unknown} baseRaw
 * @param {unknown} storedRaw
 * @param {unknown} incomingRaw
 * @param {string} [movementKey]
 * @returns {JsonRecord[] | null}
 */
const reconcileMovementListThreeWay = (
  baseRaw,
  storedRaw,
  incomingRaw,
  movementKey = undefined
) => {
  const base = indexMovementsByExplicitId(baseRaw);
  const stored = indexMovementsByExplicitId(storedRaw);
  const incoming = indexMovementsByExplicitId(incomingRaw);
  if (!base || !stored || !incoming) return null;

  const unionOrder = new Set([...stored.keys(), ...incoming.keys()]);
  /** @type {JsonRecord[]} */
  const merged = [];
  for (const id of unionOrder) {
    const baseItem = base.get(id);
    const storedItem = stored.get(id);
    const incomingItem = incoming.get(id);
    const normalizedBase = normalizeMovementItemForComparison(baseItem, movementKey);
    const normalizedStored = normalizeMovementItemForComparison(storedItem, movementKey);
    const normalizedIncoming = normalizeMovementItemForComparison(incomingItem, movementKey);
    if (
      hasSameComparableValue(normalizedIncoming, normalizedBase) ||
      hasSameComparableValue(normalizedStored, normalizedIncoming)
    ) {
      if (storedItem !== undefined) merged.push(clonePlainValue(storedItem));
    } else if (hasSameComparableValue(normalizedStored, normalizedBase)) {
      if (incomingItem !== undefined) merged.push(clonePlainValue(incomingItem));
    } else {
      return null;
    }
  }
  return merged;
};

/**
 * Detects active (non-tombstoned) movements sharing a `movementProvenance.lineageId`
 * across more than one movement classification (`discharge`, `transfer`, `cma`).
 *
 * @param {JsonRecord | null | undefined} record
 * @returns {Array<{ lineageId: string, classifications: string[], movementIds: string[] }>}
 */
const findActiveMovementLineageConflicts = record => {
  /** @type {Map<string, Array<{ classification: string, movementId: string }>>} */
  const activeByLineage = new Map();

  for (const [key, classification] of Object.entries(MOVEMENT_CLASSIFICATION_BY_KEY)) {
    const rawList = record?.[key];
    const movements = Array.isArray(rawList) ? rawList : [];
    for (const item of movements) {
      if (!isPlainObject(item)) continue;
      if (String(item.deletedAt || '').trim()) continue;
      const provenance = isPlainObject(item.movementProvenance) ? item.movementProvenance : null;
      const lineageId = String(provenance?.lineageId || '').trim();
      if (!lineageId) continue;
      const entries = activeByLineage.get(lineageId) || [];
      entries.push({
        classification,
        movementId: String(item.id || '').trim(),
      });
      activeByLineage.set(lineageId, entries);
    }
  }

  /** @type {Array<{ lineageId: string, classifications: string[], movementIds: string[] }>} */
  const conflicts = [];
  for (const [lineageId, entries] of activeByLineage.entries()) {
    const classifications = [...new Set(entries.map(entry => entry.classification))];
    if (classifications.length <= 1) continue;
    conflicts.push({
      lineageId,
      classifications,
      movementIds: entries.map(entry => entry.movementId).filter(Boolean),
    });
  }
  return conflicts;
};

/**
 * Reconciles a stale-base plain day-field patch against the current stored document using
 * client-supplied `baseValues`. Disjoint edits and non-conflicting per-ID movement edits merge;
 * conflicting edits to the same field or movement ID fail closed.
 *
 * @param {{
 *   remoteData: JsonRecord,
 *   patch: JsonRecord,
 *   baseValues: JsonRecord,
 * }} params
 * @returns {
 *   | { kind: 'apply', resolvedPatch: JsonRecord }
 *   | { kind: 'conflict', path: string, reason: 'field_changed_elsewhere' | 'movement_lineage_conflict' }
 * }
 */
const resolvePlainDayFieldPatch = ({ remoteData, patch, baseValues }) => {
  /** @type {JsonRecord} */
  const resolvedPatch = { ...patch };
  let mergedMovement = false;

  for (const [path, incomingValue] of Object.entries(patch)) {
    const storedValue = readValueAtPath(remoteData, path);
    const hasBaseEntry = Object.prototype.hasOwnProperty.call(baseValues, path);
    const baseValue = hasBaseEntry ? baseValues[path] : undefined;

    if (
      hasSameComparableValue(storedValue, incomingValue) ||
      (MOVEMENT_FIELDS.has(path) && hasSameMovementList(storedValue, incomingValue, path)) ||
      (hasBaseEntry && matchesBaseValue(storedValue, baseValue, path))
    ) {
      continue;
    }

    if (MOVEMENT_FIELDS.has(path) && hasBaseEntry) {
      const mergedList = reconcileMovementListThreeWay(baseValue, storedValue, incomingValue, path);
      if (!mergedList) {
        return { kind: 'conflict', path, reason: 'field_changed_elsewhere' };
      }
      resolvedPatch[path] = mergedList;
      mergedMovement = true;
      continue;
    }

    return { kind: 'conflict', path, reason: 'field_changed_elsewhere' };
  }

  if (mergedMovement) {
    const projected = {
      discharges: Object.prototype.hasOwnProperty.call(resolvedPatch, 'discharges')
        ? resolvedPatch.discharges
        : remoteData.discharges,
      transfers: Object.prototype.hasOwnProperty.call(resolvedPatch, 'transfers')
        ? resolvedPatch.transfers
        : remoteData.transfers,
      cma: Object.prototype.hasOwnProperty.call(resolvedPatch, 'cma')
        ? resolvedPatch.cma
        : remoteData.cma,
    };
    if (findActiveMovementLineageConflicts(projected).length > 0) {
      return { kind: 'conflict', path: 'movements', reason: 'movement_lineage_conflict' };
    }
  }

  return { kind: 'apply', resolvedPatch };
};

module.exports = {
  MOVEMENT_FIELDS,
  STAFFING_PATH,
  findActiveMovementLineageConflicts,
  hasSameComparableValue,
  hasSameValuesAtPaths,
  isBedTreePath,
  isMovementReclassificationPatch,
  isMovementRootPath,
  isPlainDayFieldPatch,
  isStaffingPatchPath,
  reconcileMovementListThreeWay,
  resolvePlainDayFieldPatch,
};
