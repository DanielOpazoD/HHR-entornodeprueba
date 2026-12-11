/**
 * Prescription Access Cloud Functions
 *
 * Callable endpoints (Gen 2 southamerica-west1) that mediate the prescription-photo backup module:
 *   - `validatePrescriptionAccessPinSantiago({ pin })`
 *   - `submitPrescriptionPhotoSantiago({ pin?, ... })`
 *   - `listPrescriptionUploadPatientOptionsSantiago({ pin?, date? })`
 *   - `listPrescriptionUploadReadonlyRecordsSantiago({ pin?, date? })`
 *   - `setPrescriptionAccessPinSantiago({ newPin })`
 */

const crypto = require('crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { HOSPITAL_ID } = require('../runtime/runtimeConfig');
const { createSantiagoCallable } = require('../runtime/santiagoCallable');
const { isAdminRole } = require('../auth/rolePredicates');
const { redactError } = require('../logging/redaction');
const {
  assertReadonlyUploadDateAllowed,
  getAccessConfigRef,
  getPrescriptionsRef,
  getUploadQuotaRef,
  listPrescriptionRecordsForDate,
  omitUndefined,
  optionalString,
  readPickerTokenSecret,
  resolveCanonicalPatientForSubmission,
  resolveIsoDate,
  resolveUploadPatientOptionForExactDate,
  resolveUploadPatientOptionsForDate,
  sanitizePickerOptionsForTransport,
} = require('./prescriptionUploadReadSupport');
const {
  PIN_HASH_ALGORITHM,
  PIN_POLICY_VERSION,
  PIN_SCRYPT_PARAMS,
  generatePinSalt,
  hashPin,
  hashPinLegacySha256,
  requireAuthentication,
  requireNewPinString,
  resolveCallerRole,
  resolveUploadPickerAccess,
  resolveUploaderIdentity,
  validatePinAgainstConfig,
} = require('./prescriptionPinAuth');

const {
  PRESCRIPTION_ASSIGNMENT_SCOPES: PRESCRIPTION_ASSIGNMENT_SCOPE_LIST,
  PRESCRIPTION_RETENTION_DAYS,
  PRESCRIPTION_TYPES: PRESCRIPTION_TYPE_LIST,
} = require('../generated/sharedDailyRecordContracts.cjs');

const PRESCRIPTION_TYPES = new Set(PRESCRIPTION_TYPE_LIST);
const PRESCRIPTION_ASSIGNMENT_SCOPES = new Set(PRESCRIPTION_ASSIGNMENT_SCOPE_LIST);
const MONTHLY_BACKUP_REVIEW_DAYS = PRESCRIPTION_RETENTION_DAYS;
const DAY_MS = 24 * 60 * 60 * 1000;
const UPLOAD_QUOTA_WINDOW_MS = 60 * 60 * 1000;
const MAX_PRESCRIPTION_UPLOADS_PER_HOUR = 120;
const MAX_BASE64_BYTES = 4 * 1024 * 1024; // 4 MB per blob (full or thumb)
const MAX_BASE64_CHARS = Math.ceil(MAX_BASE64_BYTES / 3) * 4;
const STRICT_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const MIN_DIMENSION = 32;
const MAX_DIMENSION = 4096;

/**
 * @typedef {import('./prescriptionUploadReadSupport').PrescriptionFirestore} PrescriptionFirestore
 * @typedef {import('./prescriptionUploadReadSupport').PrescriptionStorage} PrescriptionStorage
 * @typedef {{ firestore: PrescriptionFirestore; resolveRoleForEmail: ResolveRoleForEmailFn }} PrescriptionAuthDeps
 * @typedef {{ firestore: PrescriptionFirestore; storage: PrescriptionStorage; resolveRoleForEmail: ResolveRoleForEmailFn }} PrescriptionAccessDeps
 */

/** @returns {string} */
const generatePrescriptionId = () => `rx_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;

/** @param {unknown} _prescriptionType @param {string} createdAtIso */
const computeExpiresAt = (_prescriptionType, createdAtIso) =>
  new Date(new Date(createdAtIso).getTime() + MONTHLY_BACKUP_REVIEW_DAYS * DAY_MS).toISOString();

/** @param {unknown} value @param {string} fieldName */
const positiveInteger = (value, fieldName) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    throw new HttpsError('invalid-argument', `${fieldName} must be a positive integer.`);
  }
  if (parsed < MIN_DIMENSION || parsed > MAX_DIMENSION) {
    throw new HttpsError(
      'invalid-argument',
      `${fieldName} must be between ${MIN_DIMENSION} and ${MAX_DIMENSION}.`
    );
  }
  return parsed;
};

/** @param {Buffer} buffer @param {string} fieldName */
const assertJpegMagicBytes = (buffer, fieldName) => {
  if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
    throw new HttpsError('invalid-argument', `${fieldName} must be a valid JPEG image.`);
  }
};

/** @param {unknown} value @param {string} fieldName */
const decodeBase64 = (value, fieldName) => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpsError('invalid-argument', `Missing required field: ${fieldName}`);
  }
  const trimmed = value.trim();
  if (
    trimmed.length > MAX_BASE64_CHARS ||
    trimmed.length % 4 !== 0 ||
    !STRICT_BASE64_PATTERN.test(trimmed)
  ) {
    throw new HttpsError(
      'invalid-argument',
      `${fieldName} must be valid base64 within the allowed size limit.`
    );
  }
  const buffer = Buffer.from(trimmed, 'base64');
  if (!buffer.length || buffer.length > MAX_BASE64_BYTES) {
    throw new HttpsError(
      'invalid-argument',
      `${fieldName} size is invalid (must be 1–${MAX_BASE64_BYTES} bytes after decoding).`
    );
  }
  assertJpegMagicBytes(buffer, fieldName);
  return buffer;
};

/** @param {PrescriptionFirestore} firestore @param {number} [nowMs] */
const reservePrescriptionUploadSlot = async (firestore, nowMs = Date.now()) => {
  const db = /** @type {FirestoreLike} */ (/** @type {unknown} */ (firestore));
  const quotaRef = getUploadQuotaRef(db);
  const slotId = `${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
  const cutoff = nowMs - UPLOAD_QUOTA_WINDOW_MS;

  await db.runTransaction(async tx => {
    const snap = await tx.get(quotaRef);
    const data = snap.exists ? snap.data() || {} : {};
    /** @type {unknown[]} */
    const existingSlots = Array.isArray(data.recentSlots) ? data.recentSlots : [];
    const activeSlots = existingSlots.filter(
      /** @param {unknown} slot @returns {slot is { id: string; at: number }} */
      slot =>
        Boolean(
          slot &&
          typeof slot === 'object' &&
          typeof (/** @type {JsonRecord} */ (slot).id) === 'string' &&
          typeof (/** @type {JsonRecord} */ (slot).at) === 'number' &&
          Number(/** @type {JsonRecord} */ (slot).at) > cutoff
        )
    );

    if (activeSlots.length >= MAX_PRESCRIPTION_UPLOADS_PER_HOUR) {
      throw new HttpsError(
        'resource-exhausted',
        'Se alcanzó el límite temporal de carga de recetas. Reintenta en unos minutos.'
      );
    }

    tx.set(
      quotaRef,
      {
        recentSlots: [...activeSlots, { id: slotId, at: nowMs }],
        updatedAt: new Date(nowMs).toISOString(),
      },
      { merge: true }
    );
  });

  return slotId;
};

/** @param {PrescriptionFirestore} firestore @param {string | null | undefined} slotId */
const releasePrescriptionUploadSlot = async (firestore, slotId) => {
  if (!slotId) return;
  const db = /** @type {FirestoreLike} */ (/** @type {unknown} */ (firestore));
  const quotaRef = getUploadQuotaRef(db);
  try {
    await db.runTransaction(async tx => {
      const snap = await tx.get(quotaRef);
      if (!snap.exists) return;
      const data = snap.data() || {};
      /** @type {unknown[]} */
      const existingSlots = Array.isArray(data.recentSlots) ? data.recentSlots : [];
      const nextSlots = existingSlots.filter(
        slot =>
          !(slot && typeof slot === 'object' && /** @type {JsonRecord} */ (slot).id === slotId)
      );
      if (nextSlots.length === existingSlots.length) return;
      tx.set(
        quotaRef,
        {
          recentSlots: nextSlots,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
    });
  } catch (error) {
    console.error('[prescriptions/upload] failed to release quota slot:', redactError(error));
  }
};

/** @param {{ storage: PrescriptionStorage; path: string; buffer: Buffer; contentType: string }} params */
const saveImageBufferToStorage = async ({ storage, path, buffer, contentType }) => {
  const bucket = storage.bucket();
  const file = bucket.file(path);
  await file.save(buffer, {
    resumable: false,
    metadata: {
      contentType,
      cacheControl: 'private, no-store',
    },
  });
};

/** @param {{ storage: PrescriptionStorage; path: string | null | undefined }} params */
const deleteImageBlobIfPresent = async ({ storage, path }) => {
  if (!path) return;
  try {
    await storage.bucket().file(path).delete({ ignoreNotFound: true });
  } catch (error) {
    console.error('[prescriptions/upload] failed to clean blob:', redactError(error));
  }
};

/** @param {{ storage: PrescriptionStorage; fullPath: string | null | undefined; thumbPath: string | null | undefined }} params */
const cleanupUploadedPrescriptionBlobs = async ({ storage, fullPath, thumbPath }) => {
  await Promise.all([
    deleteImageBlobIfPresent({ storage, path: fullPath }),
    deleteImageBlobIfPresent({ storage, path: thumbPath }),
  ]);
};

/** @param {{ firestore: PrescriptionFirestore }} deps */
const createValidatePinHandler =
  ({ firestore }) =>
  /** @param {JsonRecord | null | undefined} data @param {CallableContextLike} [context] */
  async (data, context) => {
    await validatePinAgainstConfig(firestore, data?.pin, context);
    return { valid: true };
  };

/** @param {PrescriptionAuthDeps} deps */
const createListUploadPatientOptionsHandler =
  ({ firestore, resolveRoleForEmail }) =>
  /** @param {JsonRecord | null | undefined} data @param {CallableContextLike} [context] */
  async (data, context) => {
    const payload = data || {};
    const access = await resolveUploadPickerAccess({
      firestore,
      context,
      payload,
      resolveRoleForEmail,
    });

    const date = resolveIsoDate(payload.date);
    assertReadonlyUploadDateAllowed(date);
    const optionsResult = await resolveUploadPatientOptionsForDate(firestore, date);
    const tokenSecret =
      access.pinSalt ||
      (await readPickerTokenSecret(firestore, {
        requireConfiguredSecret: !access.isAuthenticatedStaff,
      }));
    return {
      date,
      ...sanitizePickerOptionsForTransport(optionsResult, {
        includeRut: access.isAuthenticatedStaff,
        tokenSecret,
      }),
    };
  };

/** @param {PrescriptionAccessDeps} deps */
const createListUploadReadonlyRecordsHandler =
  ({ firestore, storage, resolveRoleForEmail }) =>
  /** @param {JsonRecord | null | undefined} data @param {CallableContextLike} [context] */
  async (data, context) => {
    const payload = data || {};
    const access = await resolveUploadPickerAccess({
      firestore,
      context,
      payload,
      resolveRoleForEmail,
    });

    const date = resolveIsoDate(payload.date);
    assertReadonlyUploadDateAllowed(date);
    const records = await listPrescriptionRecordsForDate(firestore, storage, date, {
      includeSensitiveData: access.isAuthenticatedStaff,
    });
    return { date, records };
  };

/** @param {JsonRecord} payload */
const decodeAndValidateImagePayload = payload => ({
  fullBuffer: decodeBase64(payload.fullImageBase64, 'fullImageBase64'),
  thumbBuffer: decodeBase64(payload.thumbnailBase64, 'thumbnailBase64'),
  width: positiveInteger(payload.fullImageWidth, 'fullImageWidth'),
  height: positiveInteger(payload.fullImageHeight, 'fullImageHeight'),
});

/** @param {JsonRecord} payload */
const resolveAssignmentScope = payload => {
  const explicitScope = optionalString(payload.assignmentScope, 64);
  if (explicitScope) {
    if (!PRESCRIPTION_ASSIGNMENT_SCOPES.has(explicitScope)) {
      throw new HttpsError('invalid-argument', 'Categoría de receta inválida.');
    }
    return explicitScope;
  }
  return optionalString(payload.bedId, 32) ||
    optionalString(payload.patientName, 256) ||
    optionalString(payload.patientRut, 32) ||
    optionalString(payload.patientOptionKey, 128) ||
    optionalString(payload.patientIdentityToken, 64)
    ? 'patient'
    : 'unassigned';
};

/**
 * @param {{
 *   prescriptionId: string;
 *   payload: JsonRecord;
 *   uploaderIdentity: Awaited<ReturnType<typeof resolveUploaderIdentity>>;
 *   fullPath: string;
 *   thumbPath: string;
 *   fullByteSize: number;
 *   width: number;
 *   height: number;
 *   createdAt: string;
 * }} params
 */
const buildPrescriptionRecord = ({
  prescriptionId,
  payload,
  uploaderIdentity,
  fullPath,
  thumbPath,
  fullByteSize,
  width,
  height,
  createdAt,
}) => {
  const assignmentScope = resolveAssignmentScope(payload);
  const includePatient = assignmentScope === 'patient';
  return omitUndefined({
    id: prescriptionId,
    hospitalId: HOSPITAL_ID,
    prescriptionType: payload.prescriptionType,
    assignmentScope,
    bedId: includePatient ? optionalString(payload.bedId, 32) : undefined,
    patientName: includePatient ? optionalString(payload.patientName, 256) : undefined,
    patientRut: includePatient ? optionalString(payload.patientRut, 32) : undefined,
    notes: optionalString(payload.notes, 1024),
    image: {
      storagePath: fullPath,
      thumbnailStoragePath: thumbPath,
      byteSize: fullByteSize,
      width,
      height,
      contentType: 'image/jpeg',
    },
    uploader: {
      source: uploaderIdentity.source,
      uid: uploaderIdentity.uid,
      email: uploaderIdentity.email,
      displayName: optionalString(payload.uploaderDisplayName, 128),
    },
    createdAt,
    expiresAt: computeExpiresAt(payload.prescriptionType, createdAt),
  });
};

/** @param {PrescriptionAccessDeps} deps */
const createSubmitHandler =
  ({ firestore, storage, resolveRoleForEmail }) =>
  /** @param {JsonRecord | null | undefined} data @param {CallableContextLike} [context] */
  async (data, context) => {
    const payload = data || {};
    if (
      typeof payload.prescriptionType !== 'string' ||
      !PRESCRIPTION_TYPES.has(payload.prescriptionType)
    ) {
      throw new HttpsError('invalid-argument', 'Tipo de receta inválido.');
    }
    const assignmentScope = resolveAssignmentScope(payload);

    const uploaderIdentity = await resolveUploaderIdentity({
      firestore,
      context,
      payload,
      resolveRoleForEmail,
    });
    const resolvedPatient =
      assignmentScope === 'patient'
        ? await resolveCanonicalPatientForSubmission(
            firestore,
            payload,
            uploaderIdentity.pinSalt || undefined
          )
        : null;
    const { fullBuffer, thumbBuffer, width, height } = decodeAndValidateImagePayload(payload);
    const uploadSlotId = await reservePrescriptionUploadSlot(firestore);

    const prescriptionId = generatePrescriptionId();
    const storagePrefix = `prescriptions/${HOSPITAL_ID}/${prescriptionId}`;
    const fullPath = `${storagePrefix}/full.jpg`;
    const thumbPath = `${storagePrefix}/thumb.jpg`;

    try {
      await saveImageBufferToStorage({
        storage,
        path: fullPath,
        buffer: fullBuffer,
        contentType: 'image/jpeg',
      });
      await saveImageBufferToStorage({
        storage,
        path: thumbPath,
        buffer: thumbBuffer,
        contentType: 'image/jpeg',
      });

      const record = buildPrescriptionRecord({
        prescriptionId,
        payload: resolvedPatient ? { ...payload, ...resolvedPatient } : payload,
        uploaderIdentity,
        fullPath,
        thumbPath,
        fullByteSize: fullBuffer.length,
        width,
        height,
        createdAt: new Date().toISOString(),
      });

      await getPrescriptionsRef(firestore).doc(prescriptionId).set(record);
      return { id: prescriptionId, expiresAt: record.expiresAt };
    } catch (error) {
      await Promise.all([
        cleanupUploadedPrescriptionBlobs({ storage, fullPath, thumbPath }),
        releasePrescriptionUploadSlot(firestore, uploadSlotId),
      ]);
      throw error;
    }
  };

/** @param {PrescriptionAuthDeps} deps */
const createSetPinHandler =
  ({ firestore, resolveRoleForEmail }) =>
  /** @param {JsonRecord | null | undefined} data @param {CallableContextLike} [context] */
  async (data, context) => {
    requireAuthentication(context);
    const role = await resolveCallerRole(context, resolveRoleForEmail);
    if (!isAdminRole(role)) {
      throw new HttpsError('permission-denied', 'Solo administradores pueden cambiar el PIN.');
    }
    const newPin = requireNewPinString(data?.newPin);
    const salt = generatePinSalt();
    const hash = await hashPin(newPin, salt);
    await getAccessConfigRef(firestore).set(
      {
        pinHash: hash,
        pinSalt: salt,
        pinHashAlgorithm: PIN_HASH_ALGORITHM,
        pinHashParams: PIN_SCRYPT_PARAMS,
        pinPolicyVersion: PIN_POLICY_VERSION,
        failedAttempts: 0,
        lockedUntil: null,
        globalFailedAttempts: 0,
        globalFailureWindowStartedAt: null,
        globalLockedUntil: null,
        pinUpdatedAt: new Date().toISOString(),
        pinUpdatedBy: String(context?.auth?.token?.email || '') || null,
      },
      { merge: true }
    );
    return { ok: true };
  };

/** @param {PrescriptionAccessDeps} deps */
const createPrescriptionAccessFunctions = ({ firestore, storage, resolveRoleForEmail }) => {
  const validatePinHandler = createValidatePinHandler({ firestore });
  const listPatientOptionsHandler = createListUploadPatientOptionsHandler({
    firestore,
    resolveRoleForEmail,
  });
  const listReadonlyRecordsHandler = createListUploadReadonlyRecordsHandler({
    firestore,
    storage,
    resolveRoleForEmail,
  });
  const submitHandler = createSubmitHandler({ firestore, storage, resolveRoleForEmail });
  const setPinHandler = createSetPinHandler({ firestore, resolveRoleForEmail });
  const standardSantiagoOptions = /** @type {const} */ ({
    memory: '256MiB',
    concurrency: 1,
    maxInstances: 10,
    timeoutSeconds: 60,
  });

  return {
    validatePrescriptionAccessPinSantiago: createSantiagoCallable(
      validatePinHandler,
      standardSantiagoOptions
    ),
    listPrescriptionUploadPatientOptionsSantiago: createSantiagoCallable(
      listPatientOptionsHandler,
      standardSantiagoOptions
    ),
    listPrescriptionUploadReadonlyRecordsSantiago: createSantiagoCallable(
      listReadonlyRecordsHandler,
      standardSantiagoOptions
    ),
    submitPrescriptionPhotoSantiago: createSantiagoCallable(submitHandler, {
      memory: '512MiB',
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 60,
    }),
    setPrescriptionAccessPinSantiago: createSantiagoCallable(
      setPinHandler,
      standardSantiagoOptions
    ),
  };
};

module.exports = {
  createPrescriptionAccessFunctions,
  // Direct handler factories for tests (avoid functions.https.onCall wrapping).
  createValidatePinHandler,
  createListUploadPatientOptionsHandler,
  createListUploadReadonlyRecordsHandler,
  createSubmitHandler,
  createSetPinHandler,
  // Pure helpers exposed for unit testing.
  hashPin,
  hashPinLegacySha256,
  generatePinSalt,
  computeExpiresAt,
  // Shared server-side access guard for QR flows that intentionally reuse
  // the prescription PIN. The PIN itself never leaves this module/config.
  validatePinAgainstConfig,
  resolveUploadPatientOptionForExactDate,
};
