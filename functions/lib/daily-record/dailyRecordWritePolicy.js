// Who may write a daily record, which paths a patch may touch and what a write may never erase.
const { HttpsError } = require('firebase-functions/v2/https');
const { hospitalDayStart } = require('../hospitalCalendarDay');
const { requireAuthenticatedEmail } = require('../auth/authPolicies');
const {
  ADMIN_OR_HOSPITAL_NURSE_ROLES,
  canWriteDailyRecordRole,
  isAdminRole,
  isHospitalNurseRole,
} = require('../auth/rolePredicates');
const {
  CLINICAL_AUTHORITY_BED_FIELDS,
  SERVER_ONLY_CLINICAL_PATCH_FIELDS,
  evaluateDailyRecordClinicalAuthority,
  mergeRayenSyncHistory,
  findPatientErasures,
  findPersistedEpisodeDowngrades,
  isClinicalAuthorityBedScalarPath,
} = require('../generated/sharedDailyRecordContracts.cjs');
const {
  RAYEN_BATCH_ONLY_CLINICAL_FIELDS,
  isRayenClinicalWriteFenceActive,
} = require('./dailyRecordClinicalFieldPreservation');
const { FORBIDDEN_PATCH_PATH_SEGMENTS, isPlainObject } = require('./dailyRecordWriteRequest');

/** @typedef {import('./dailyRecordWriteRequest').ParsedIntentionalBedClear} ParsedIntentionalBedClear */
/** @typedef {{ bedId: string, target?: string }} IntentionalBedClearRef */
/**
 * @typedef {{
 *   kind: 'structuralField' | 'patientField' | 'bedTypeOverride',
 *   bedId: string,
 *   field: string,
 *   target?: 'bed' | 'clinicalCrib',
 * }} ParsedAuthorizedPatchPath
 */

const ALLOWED_DAILY_RECORD_PATCH_FIELDS = new Set([
  ...CLINICAL_AUTHORITY_BED_FIELDS,
  ...SERVER_ONLY_CLINICAL_PATCH_FIELDS,
]);

/** @type {Set<unknown>} */
const ALLOWED_DAILY_RECORD_BED_TYPE_OVERRIDE_VALUES = new Set(['UTI', 'UCI', 'MEDIA', null]);
const STRUCTURAL_DAILY_RECORD_PATCH_ROLES = ADMIN_OR_HOSPITAL_NURSE_ROLES;

const specialtyEpisodeEnabled = () => process.env.HHR_SPECIALTY_EPISODE_ASSIGNMENT === 'enabled';

/**
 * @param {string} path
 * @param {string | null | undefined} role
 * @param {ParsedIntentionalBedClear | IntentionalBedClearInput | IntentionalBedClearRef | null} [intentionalBedClear]
 * @returns {ParsedAuthorizedPatchPath}
 */
const parseAuthorizedPatchPath = (path, role, intentionalBedClear = null) => {
  const parts = String(path)
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);
  const hasStructuralRole =
    typeof role === 'string' && STRUCTURAL_DAILY_RECORD_PATCH_ROLES.has(role);

  if (
    intentionalBedClear &&
    path ===
      (intentionalBedClear.target === 'clinicalCrib'
        ? `beds.${intentionalBedClear.bedId}.clinicalCrib`
        : `beds.${intentionalBedClear.bedId}`) &&
    hasStructuralRole
  ) {
    return {
      kind: 'structuralField',
      bedId: intentionalBedClear.bedId,
      field: intentionalBedClear.target === 'clinicalCrib' ? 'clinicalCrib' : 'bed',
    };
  }

  const bedId = parts[1];
  const patientField = parts[2];
  const hasForbiddenSegment = parts.some(part => FORBIDDEN_PATCH_PATH_SEGMENTS.has(part));
  const isCribField = parts.length === 4 && parts[2] === 'clinicalCrib';
  const resolvedField = isCribField ? parts[3] : patientField;
  const isDirectAllowedBedField =
    parts.length === 3 &&
    parts[0] === 'beds' &&
    typeof bedId === 'string' &&
    typeof patientField === 'string' &&
    ALLOWED_DAILY_RECORD_PATCH_FIELDS.has(patientField);
  if (
    !hasForbiddenSegment &&
    typeof bedId === 'string' &&
    typeof resolvedField === 'string' &&
    (isClinicalAuthorityBedScalarPath(path) || isDirectAllowedBedField)
  ) {
    return {
      kind: 'patientField',
      bedId,
      field: resolvedField,
      target: isCribField ? 'clinicalCrib' : 'bed',
    };
  }

  if (
    parts.length === 2 &&
    parts[0] === 'bedTypeOverrides' &&
    typeof bedId === 'string' &&
    !parts.some(part => FORBIDDEN_PATCH_PATH_SEGMENTS.has(part))
  ) {
    return {
      kind: 'bedTypeOverride',
      bedId,
      field: 'bedTypeOverride',
    };
  }

  // Once policy schema v2 is active, Firestore deliberately fences the whole beds tree.
  // Admin/nurse structural edits are therefore authorized here and later merged while preserving
  // every server-owned clinical field. Other roles retain the narrow allowlist above.
  const lastSegment = parts[parts.length - 1];
  if (
    parts.length >= 3 &&
    parts[0] === 'beds' &&
    typeof bedId === 'string' &&
    typeof lastSegment === 'string' &&
    !parts.some(part => FORBIDDEN_PATCH_PATH_SEGMENTS.has(part)) &&
    hasStructuralRole
  ) {
    return {
      kind: 'structuralField',
      bedId,
      field: lastSegment,
    };
  }

  throw new HttpsError(
    'invalid-argument',
    `Daily record patch path is not allowed: ${String(path).slice(0, 120)}`
  );
};

/**
 * @param {{
 *   path: string,
 *   value: unknown,
 *   parsedPath: ParsedAuthorizedPatchPath,
 *   patchPaths: Set<string>,
 * }} params
 * @returns {void}
 */
const assertAuthorizedPatchValue = ({ path, value, parsedPath, patchPaths }) => {
  if (parsedPath.kind !== 'bedTypeOverride') {
    return;
  }

  if (!ALLOWED_DAILY_RECORD_BED_TYPE_OVERRIDE_VALUES.has(value)) {
    throw new HttpsError(
      'invalid-argument',
      `Daily record bed type override value is not allowed: ${String(path).slice(0, 120)}`
    );
  }

  if (
    !patchPaths.has(`beds.${parsedPath.bedId}.upcChecklist`) &&
    !patchPaths.has(`beds.${parsedPath.bedId}.isUPC`)
  ) {
    throw new HttpsError(
      'invalid-argument',
      `Daily record bed type override must accompany a UPC patch: ${String(path).slice(0, 120)}`
    );
  }
};

/**
 * @param {{
 *   remoteData: DailyRecordDoc | JsonRecord | null | undefined,
 *   patch: JsonRecord,
 *   role: string | null | undefined,
 *   intentionalBedClear?: ParsedIntentionalBedClear | IntentionalBedClearInput | IntentionalBedClearRef | null,
 * }} params
 * @returns {{ requiresStructuralAuthority: boolean }}
 */
const inspectAuthorizedPatch = ({ remoteData, patch, role, intentionalBedClear = null }) => {
  const patchPaths = new Set(Object.keys(patch));
  const remoteBeds = isPlainObject(remoteData?.beds)
    ? /** @type {Record<string, DailyRecordPatientDoc | undefined>} */ (remoteData.beds)
    : null;
  let requiresStructuralAuthority = false;
  Object.entries(patch).forEach(([path, value]) => {
    const parsedPath = parseAuthorizedPatchPath(path, role, intentionalBedClear);
    if (parsedPath.kind === 'structuralField') {
      const patient = remoteBeds?.[parsedPath.bedId];
      if (!isPlainObject(patient)) {
        throw new HttpsError(
          'failed-precondition',
          `Daily record patch target bed is not present: ${parsedPath.bedId}`
        );
      }
      const isBlockStateField =
        parsedPath.field === 'isBlocked' || parsedPath.field === 'blockedReason';
      if (patient.isBlocked === true && !isBlockStateField) {
        throw new HttpsError(
          'failed-precondition',
          `Daily record patch target bed is blocked: ${parsedPath.bedId}`
        );
      }
      const crib = isPlainObject(patient.clinicalCrib) ? patient.clinicalCrib : null;
      if (
        parsedPath.field === 'isBlocked' &&
        value === true &&
        (String(patient.patientName ?? '').trim() || String(crib?.patientName ?? '').trim())
      ) {
        throw new HttpsError(
          'failed-precondition',
          `Cannot block an occupied bed: ${parsedPath.bedId}`
        );
      }
      requiresStructuralAuthority = true;
      return;
    }
    assertAuthorizedPatchValue({ path, value, parsedPath, patchPaths });
    const { bedId } = parsedPath;
    const patient = remoteBeds?.[bedId];
    if (!isPlainObject(patient)) {
      throw new HttpsError(
        'failed-precondition',
        `Daily record patch target bed is not present: ${bedId}`
      );
    }
    if (patient.isBlocked === true) {
      throw new HttpsError(
        'failed-precondition',
        `Daily record patch target bed is blocked: ${bedId}`
      );
    }
    if (parsedPath.target === 'clinicalCrib' && !isPlainObject(patient.clinicalCrib)) {
      throw new HttpsError(
        'failed-precondition',
        `Daily record patch target clinical crib is not present: ${bedId}`
      );
    }
    if (
      !patient.clinicalEpisodeId &&
      !patient.rut &&
      !patient.patientName &&
      !patient.admissionDate
    ) {
      throw new HttpsError(
        'failed-precondition',
        `Daily record patch target bed has no active clinical episode identity: ${bedId}`
      );
    }
  });
  return { requiresStructuralAuthority };
};

// Solo los campos EXCLUSIVOS del lote (mediciones y checkpoint) quedan
// vallados para parches directos: los dispositivos (devices/deviceDetails/
// deviceInstanceHistory) son datos operacionales que enfermería gestiona a
// mano entre corridas — vallarlos dejaba «agregar LA/SNG» guardando solo en
// local y perdiéndose al recargar (verificado en vivo 31-08).
const RAYEN_FENCED_PATCH_FIELDS = new Set(RAYEN_BATCH_ONLY_CLINICAL_FIELDS);

/**
 * @param {string} path
 * @returns {boolean}
 */
const isRayenClinicalOwnedPatchPath = path => {
  const parts = String(path)
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);
  if (parts[0] !== 'beds' || !parts[1]) return false;
  const field = parts[2];
  if (field && RAYEN_FENCED_PATCH_FIELDS.has(field)) return true;
  const cribField = parts[3];
  return field === 'clinicalCrib' && Boolean(cribField && RAYEN_FENCED_PATCH_FIELDS.has(cribField));
};

/**
 * @param {JsonRecord} patch
 * @returns {void}
 */
const assertNoRayenClinicalOwnedPatch = patch => {
  if (!Object.keys(patch).some(isRayenClinicalOwnedPatchPath)) return;
  throw new HttpsError(
    'failed-precondition',
    'Rayen clinical fields must be written through the authoritative clinical batch.'
  );
};

// From 24 hours before to 48 hours after the day's hospital midnight (TIME-02), as the Firestore
// rules allow. The Admin SDK skips those rules, so the day's date sets that midnight: never a
// dateTimestamp, which the client sends and a full save stores as sent.
/**
 * @param {number} dayStart
 */
const isWithinNurseEditingWindow = dayStart => {
  const now = Date.now();
  return now > dayStart - 86_400_000 && now < dayStart + 172_800_000;
};

// Every non-admin patch keeps to the editing window (SAVE-04), clinical fields included,
// preventing doctors/editors from mutating closed historical days. Only admin has no window.
/**
 * @param {{ date: string, role: string | null | undefined }} params
 * @returns {void}
 */
const assertNursePatchWindow = ({ date, role }) => {
  if (isAdminRole(role) || isWithinNurseEditingWindow(hospitalDayStart(date))) return;
  throw new HttpsError(
    'permission-denied',
    'The nurse editing window for this daily record has closed.'
  );
};

/**
 * @param {{ policySnapshot: FirestoreDocumentSnapshotLike | null | undefined }} params
 * @returns {void}
 */
const assertStructuralPatchPolicy = ({ policySnapshot }) => {
  if (!isRayenClinicalWriteFenceActive(policySnapshot)) {
    throw new HttpsError(
      'failed-precondition',
      'Structural daily record patches require the schema-v2 server clinical authority fence.'
    );
  }
};

/**
 * @param {{
 *   date: string,
 *   snapshot: FirestoreDocumentSnapshotLike,
 *   record: DailyRecordDoc | JsonRecord | null | undefined,
 *   role: string | null | undefined,
 * }} params
 * @returns {void}
 */
const assertFullRecordWritePolicy = ({ date, snapshot, record, role }) => {
  if (!snapshot.exists) {
    if (isAdminRole(role)) return;
    if (isHospitalNurseRole(role) && isWithinNurseEditingWindow(hospitalDayStart(date))) return;
    throw new HttpsError(
      'permission-denied',
      isHospitalNurseRole(role)
        ? 'The nurse editing window for this daily record has closed.'
        : 'Only administrators and hospital nurses can create daily records.'
    );
  }

  if (isAdminRole(role)) return;
  if (
    isHospitalNurseRole(role) &&
    Number.isFinite(Number(record?.dateTimestamp)) &&
    isWithinNurseEditingWindow(hospitalDayStart(date))
  ) {
    return;
  }

  throw new HttpsError(
    'permission-denied',
    isHospitalNurseRole(role)
      ? 'The nurse editing window for this daily record has closed.'
      : 'This role must use its scoped daily-record write operation.'
  );
};

/**
 * @param {DailyRecordDoc | JsonRecord} record
 */
const assertClinicalAuthority = record => {
  const result = evaluateDailyRecordClinicalAuthority(record);
  return result;
};

/**
 * @param {{
 *   context: CallableContextLike,
 *   resolveRoleForEmail: ResolveRoleForEmailFn,
 *   requiredRole?: string,
 * }} params
 * @returns {Promise<{ email: string, role: string }>}
 */
const assertAuthorizedDailyRecordWriter = async ({
  context,
  resolveRoleForEmail,
  requiredRole = undefined,
}) => {
  const email = requireAuthenticatedEmail(context);
  const resolvedRole = await resolveRoleForEmail(email, context);

  if (requiredRole && resolvedRole !== requiredRole) {
    throw new HttpsError(
      'permission-denied',
      'This daily-record operation requires an administrator.'
    );
  }
  if (!canWriteDailyRecordRole(resolvedRole)) {
    throw new HttpsError(
      'permission-denied',
      'Only authorized clinical users can save daily records.'
    );
  }

  return { email, role: resolvedRole };
};

/**
 * @param {{
 *   snapshot: FirestoreDocumentSnapshotLike,
 *   record: DailyRecordDoc | JsonRecord,
 *   intentionalBedClear?: ParsedIntentionalBedClear | IntentionalBedClearInput | IntentionalBedClearRef | null,
 * }} params
 * @returns {void}
 */
const assertNoPatientErasures = ({ snapshot, record, intentionalBedClear = null }) => {
  if (!snapshot.exists) {
    return;
  }
  const erasures = findPatientErasures(snapshot.data() || {}, record).filter(erasure => {
    if (!intentionalBedClear) return true;
    if (intentionalBedClear.target === 'clinicalCrib') {
      return erasure.bedId !== `${intentionalBedClear.bedId} (cuna RN)`;
    }
    return (
      erasure.bedId !== intentionalBedClear.bedId &&
      erasure.bedId !== `${intentionalBedClear.bedId} (cuna RN)`
    );
  });
  if (erasures.length === 0) {
    return;
  }
  const detail = erasures
    .map(erasure => `${erasure.bedId} (${erasure.remotePatientName})`)
    .join(', ');
  throw new HttpsError(
    'failed-precondition',
    `La cama ${detail} tiene un paciente en la nube pero está vacía en la copia entrante. ` +
      'El guardado fue bloqueado para evitar pérdida de datos.'
  );
};

/**
 * @param {{
 *   snapshot: FirestoreDocumentSnapshotLike,
 *   record: DailyRecordDoc | JsonRecord,
 * }} params
 * @returns {void}
 */
const assertNoPersistedEpisodeDowngrades = ({ snapshot, record }) => {
  if (!snapshot.exists) return;
  const downgrades = findPersistedEpisodeDowngrades(snapshot.data() || {}, record);
  if (!downgrades.length) return;
  const detail = downgrades.map(item => item.bedId).join(', ');
  throw new HttpsError(
    'failed-precondition',
    `El guardado se bloqueó porque esta copia perdió la referencia del episodio en ${detail}. ` +
      'Recarga el censo y revisa el paciente y su ingreso antes de volver a guardar.'
  );
};

// Only this run may be supplied. Keep the other events from the exact version read here.
/** @param {{date:string, snapshot:FirestoreDocumentSnapshotLike, role:string|null|undefined, patch:JsonRecord}} input */
const rayenCheckpointPatch = ({ date, snapshot, role, patch }) => {
  const { rayenSync: stamp, rayenSyncHistory: events } = patch;
  const event = Array.isArray(events) && events.length === 1 && events[0];
  const record = snapshot.data() || {};
  const ts = record.dateTimestamp;
  assertFullRecordWritePolicy({ date, snapshot, role, record });
  if (
    !isAdminRole(role) &&
    (typeof ts !== 'number' ||
      !Number.isSafeInteger(ts) ||
      !isWithinNurseEditingWindow(ts) ||
      new Date(ts).toISOString().slice(0, 10) !== date)
  ) {
    throw new HttpsError('permission-denied', 'Invalid daily record editing window.');
  }
  if (
    record.date !== date ||
    Object.keys(patch).length !== 2 ||
    !isPlainObject(stamp) ||
    !isPlainObject(event) ||
    !event.id ||
    event.id !== stamp.runId ||
    event.sourceDate !== date ||
    event.status !== 'applied' ||
    stamp.status !== 'applied' ||
    typeof event.startedAt !== 'string' ||
    event.startedAt !== stamp.at ||
    event.by !== stamp.by
  ) {
    throw new HttpsError('invalid-argument', 'Invalid Rayen synchronization checkpoint.');
  }
  const history = Array.isArray(record.rayenSyncHistory) ? record.rayenSyncHistory : [];
  return { rayenSync: stamp, rayenSyncHistory: mergeRayenSyncHistory(history, [event]) };
};

module.exports = {
  rayenCheckpointPatch,
  STRUCTURAL_DAILY_RECORD_PATCH_ROLES,
  assertAuthorizedDailyRecordWriter,
  assertClinicalAuthority,
  assertFullRecordWritePolicy,
  assertNoPatientErasures,
  assertNoPersistedEpisodeDowngrades,
  assertNoRayenClinicalOwnedPatch,
  assertNursePatchWindow,
  assertStructuralPatchPolicy,
  inspectAuthorizedPatch,
  specialtyEpisodeEnabled,
};
