const crypto = require('crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { getHospitalRef } = require('../runtime/runtimeConfig');
const {
  addCalendarDays,
  hospitalCalendarDay,
  hospitalDayStart,
  isCalendarDay,
} = require('../hospitalCalendarDay');
const { redactError } = require('../logging/redaction');
const { resolveStorageDownloadUrl } = require('../runtime/storageDownloadUrl');

/**
 * @typedef {FirestoreLike | import('firebase-admin/firestore').Firestore} PrescriptionFirestore
 * @typedef {FirebaseStorageLike | import('firebase-admin/storage').Storage} PrescriptionStorage
 * @typedef {'active' | 'discharge' | 'transfer'} UploadPatientStatus
 * @typedef {{ key: string; bedId: string; patientName: string; patientRut: string; patientStatus: UploadPatientStatus }} UploadPatientOption
 * @typedef {{ sourceDate: string; isFallbackFromPreviousDay: boolean; patientOptions: UploadPatientOption[] }} UploadPatientOptionsResult
 * @typedef {{ key: string; bedId: string; patientName: string; patientRut: string; patientIdentityToken?: string; patientStatus: UploadPatientStatus }} TransportUploadPatientOption
 */

/** @param {PrescriptionFirestore} firestore @returns {FirestoreCollectionRefLike} */
const getPrescriptionsRef = firestore =>
  /** @type {FirestoreCollectionRefLike} */ (
    /** @type {unknown} */ (getHospitalRef(firestore).collection('prescriptions'))
  );
/** @param {PrescriptionFirestore} firestore @returns {FirestoreDocumentRefLike} */
const getAccessConfigRef = firestore =>
  /** @type {FirestoreDocumentRefLike} */ (
    /** @type {unknown} */ (
      getHospitalRef(firestore).collection('config').doc('prescriptionsAccess')
    )
  );
/** @param {PrescriptionFirestore} firestore @param {string} sourceKey @returns {FirestoreDocumentRefLike} */
const getPinLockoutRef = (firestore, sourceKey) =>
  /** @type {FirestoreDocumentRefLike} */ (
    /** @type {unknown} */ (
      getHospitalRef(firestore).collection('prescriptionPinLockouts').doc(sourceKey)
    )
  );
/** @param {PrescriptionFirestore} firestore @returns {FirestoreDocumentRefLike} */
const getUploadQuotaRef = firestore =>
  /** @type {FirestoreDocumentRefLike} */ (
    /** @type {unknown} */ (
      getHospitalRef(firestore).collection('config').doc('prescriptionsUploadQuota')
    )
  );
/** @param {PrescriptionFirestore} firestore @returns {FirestoreCollectionRefLike} */
const getFunctionsTelemetryRef = firestore =>
  /** @type {FirestoreCollectionRefLike} */ (
    /** @type {unknown} */ (getHospitalRef(firestore).collection('functionsTelemetry'))
  );
/** @param {PrescriptionFirestore} firestore @param {string} date @returns {FirestoreDocumentRefLike} */
const getDailyRecordRef = (firestore, date) =>
  /** @type {FirestoreDocumentRefLike} */ (
    /** @type {unknown} */ (getHospitalRef(firestore).collection('dailyRecords').doc(date))
  );

/** @param {{ sourceDate?: string; key?: string; patientRut?: string; secret?: string | null }} params */
const createPatientIdentityToken = ({ sourceDate, key, patientRut, secret }) => {
  const resolvedSecret = typeof secret === 'string' ? secret.trim() : '';
  if (!resolvedSecret) {
    throw new HttpsError(
      'failed-precondition',
      'No hay clave configurada para validar la selección de paciente.'
    );
  }
  return crypto
    .createHmac('sha256', resolvedSecret)
    .update(
      `${String(sourceDate || '')}|${String(key || '')}|${patientDocumentIdentityKey(patientRut)}`
    )
    .digest('hex')
    .slice(0, 24);
};

/** @param {unknown} candidate @param {unknown} expected */
const tokensMatchTimingSafe = (candidate, expected) => {
  if (typeof candidate !== 'string' || typeof expected !== 'string') return false;
  const left = Buffer.from(candidate, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

/** @param {PrescriptionFirestore} firestore @param {{ requireConfiguredSecret?: boolean }} [options] @returns {Promise<string | null>} */
const readPickerTokenSecret = async (firestore, { requireConfiguredSecret = false } = {}) => {
  try {
    const snap = await getAccessConfigRef(firestore).get();
    const salt = snap?.exists ? snap.data()?.pinSalt : null;
    if (typeof salt === 'string' && salt.trim()) return salt;
  } catch (error) {
    if (requireConfiguredSecret) {
      throw new HttpsError('unavailable', 'No se pudo verificar la configuración de acceso.');
    }
    console.error('[prescriptions/picker] failed to read pinSalt:', redactError(error));
  }
  if (requireConfiguredSecret) {
    throw new HttpsError(
      'failed-precondition',
      'Acceso de recetas no configurado. Pide al administrador que defina un PIN.'
    );
  }
  return null;
};

/** @param {unknown} value @returns {string | undefined} */
const toPatientInitials = value => {
  const tokens = typeof value === 'string' ? value.trim().split(/\s+/) : [];
  const letters = tokens.map(t => t.match(/\p{L}/u)?.[0]?.toUpperCase()).filter(Boolean);
  return letters.length > 0 ? letters.map(l => `${l}.`).join(' ') : undefined;
};

/**
 * @param {UploadPatientOptionsResult} optionsResult
 * @param {{ includeRut?: boolean; tokenSecret?: string | null }} [options]
 * @returns {{ sourceDate: string; isFallbackFromPreviousDay: boolean; patientOptions: TransportUploadPatientOption[] }}
 */
const sanitizePickerOptionsForTransport = (
  optionsResult,
  { includeRut = false, tokenSecret = null } = {}
) => {
  const resolvedSecret = typeof tokenSecret === 'string' && tokenSecret.trim() ? tokenSecret : null;
  if (!includeRut && !resolvedSecret) {
    throw new HttpsError(
      'failed-precondition',
      'Acceso de recetas no configurado. Pide al administrador que defina un PIN.'
    );
  }
  return {
    ...optionsResult,
    patientOptions: (optionsResult.patientOptions || []).map(option => ({
      key: option.key,
      bedId: option.bedId,
      patientName: includeRut ? option.patientName : toPatientInitials(option.patientName) || '',
      patientRut: includeRut ? option.patientRut : '',
      ...(resolvedSecret
        ? {
            patientIdentityToken: createPatientIdentityToken({
              sourceDate: optionsResult.sourceDate,
              key: option.key,
              patientRut: option.patientRut,
              secret: resolvedSecret,
            }),
          }
        : {}),
      patientStatus: option.patientStatus,
    })),
  };
};

/** @param {unknown} value @param {number} [maxLength] */
const optionalString = (value, maxLength = 512) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, maxLength) : undefined;

/** @param {unknown} value */
const resolveIsoDate = value => {
  if (value === undefined || value === null || value === '') return hospitalCalendarDay();
  if (!isCalendarDay(value)) {
    throw new HttpsError('invalid-argument', 'Fecha de censo inválida.');
  }
  return value;
};

/** @param {string} isoDate */
const previousIsoDay = isoDate => addCalendarDays(isoDate, -1);

/**
 * Removes keys whose value is `undefined` (Firestore rejects undefined).
 * @template T @param {T} value @returns {T}
 */
const omitUndefined = value => {
  if (Array.isArray(value)) {
    return /** @type {T} */ (value.map(item => omitUndefined(item)));
  }
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    /** @type {JsonRecord} */
    const result = {};
    for (const [key, nested] of Object.entries(value)) {
      if (nested === undefined) continue;
      result[key] = omitUndefined(nested);
    }
    return /** @type {T} */ (result);
  }
  return value;
};

// Keep document equivalence aligned with src/utils/rutUtils.ts (separate server runtime).
/** @param {unknown} value */
const patientDocumentIdentityKey = value => {
  const text = String(value || '');
  if (!/\d/.test(text)) return '';
  const hasNonRutLetter = /\p{L}/u.test(text.replace(/[kK](?=[^\p{L}\p{N}]*$)/u, ''));
  return hasNonRutLetter
    ? `passport:${text.toUpperCase().replace(/[\s.-]/g, '')}`
    : (text.match(/[0-9kK]/g) || []).join('').toUpperCase();
};

/** @param {unknown} movements @param {'discharge' | 'transfer'} scope @returns {UploadPatientOption[]} */
const buildMovementPatientOptions = (movements, scope) => {
  if (!Array.isArray(movements)) return [];
  return movements.flatMap((movement, index) => {
    if (!movement || typeof movement !== 'object') return [];
    const movementRecord = /** @type {JsonRecord} */ (movement);
    // A deleted movement is not a person to choose, as in the app's own selector.
    if (String(movementRecord.deletedAt || '').trim()) return [];
    const bedId =
      optionalString(movementRecord.bedId, 32) || optionalString(movementRecord.bedName, 32) || '';
    const patientName = optionalString(movementRecord.patientName, 256) || '';
    const patientRut = optionalString(movementRecord.rut, 32) || '';
    if (!bedId || (!patientName && !patientRut)) return [];
    const movementId = optionalString(movementRecord.id, 64) || `${bedId}-${patientRut || index}`;
    return [
      {
        key: `${scope}:${movementId}`,
        bedId,
        patientName,
        patientRut,
        patientStatus: scope,
      },
    ];
  });
};

/** @param {DailyRecordDoc | null | undefined} dailyRecord @returns {UploadPatientOption[]} */
const buildPatientOptionsFromDailyRecord = dailyRecord => {
  const beds = dailyRecord?.beds || {};
  /** @type {Set<string>} */
  const seen = new Set();
  /** @param {UploadPatientOption} option */
  const nameKey = option =>
    option.patientName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .replace(/\s+/g, ' ')
      .toLocaleLowerCase('es');
  /** @param {UploadPatientOption} option */
  const remember = option => {
    // Keep the first status (active, discharge, transfer) when the same person reappears.
    const identityKey =
      patientDocumentIdentityKey(option.patientRut) ||
      `bed:${JSON.stringify([option.bedId, nameKey(option)])}`;
    if (seen.has(identityKey)) return false;
    seen.add(identityKey);
    return true;
  };

  /** @type {UploadPatientOption[]} */
  const activeBedOptions = Object.entries(beds)
    .filter(
      /** @param {[string, DailyRecordPatientDoc | undefined]} entry @returns {entry is [string, DailyRecordPatientDoc]} */
      entry => {
        const patient = entry[1];
        return Boolean(
          patient && !patient.isBlocked && (patient.patientName?.trim() || patient.rut?.trim())
        );
      }
    )
    .map(([bedId, patient]) => ({
      key: bedId,
      bedId,
      patientName: optionalString(patient.patientName, 256) || '',
      patientRut: optionalString(patient.rut, 32) || '',
      patientStatus: /** @type {'active'} */ ('active'),
    }));

  const movementOptions = [
    ...buildMovementPatientOptions(dailyRecord?.discharges, 'discharge'),
    ...buildMovementPatientOptions(dailyRecord?.transfers, 'transfer'),
  ];

  const kept = [...activeBedOptions, ...movementOptions].filter(remember);
  // Old movements without an id share one fallback key (R1-RN). When several undocumented people
  // share it, every one of them is keyed by name: a key then names the same person or stops
  // existing when the census changes between listing and uploading, never someone else.
  /** @type {Map<string, number>} */
  const undocumentedKeyCount = new Map();
  for (const option of kept) {
    if (patientDocumentIdentityKey(option.patientRut)) continue;
    undocumentedKeyCount.set(option.key, (undocumentedKeyCount.get(option.key) || 0) + 1);
  }
  return kept
    .map(option => {
      const shared =
        !patientDocumentIdentityKey(option.patientRut) &&
        (undocumentedKeyCount.get(option.key) || 0) > 1;
      return shared ? { ...option, key: `${option.key}:${nameKey(option)}` } : option;
    })
    .sort((a, b) => a.bedId.localeCompare(b.bedId, 'es', { numeric: true }));
};

/** @param {PrescriptionFirestore} firestore @param {string} date @returns {Promise<UploadPatientOptionsResult>} */
const resolveUploadPatientOptionsForDate = async (firestore, date) => {
  const snap = await getDailyRecordRef(firestore, date).get();
  const dailyRecord = snap.exists
    ? /** @type {DailyRecordDoc | null} */ (snap.data() || null)
    : null;
  const patientOptions = buildPatientOptionsFromDailyRecord(dailyRecord);
  if (patientOptions.length > 0) {
    return { sourceDate: date, isFallbackFromPreviousDay: false, patientOptions };
  }

  const fallbackDate = previousIsoDay(date);
  const fallbackSnap = await getDailyRecordRef(firestore, fallbackDate).get();
  const fallbackDailyRecord = fallbackSnap.exists
    ? /** @type {DailyRecordDoc | null} */ (fallbackSnap.data() || null)
    : null;
  const fallbackPatientOptions = buildPatientOptionsFromDailyRecord(fallbackDailyRecord);
  if (fallbackPatientOptions.length > 0) {
    return {
      sourceDate: fallbackDate,
      isFallbackFromPreviousDay: true,
      patientOptions: fallbackPatientOptions,
    };
  }

  return { sourceDate: date, isFallbackFromPreviousDay: false, patientOptions };
};

/** @param {string} date */
const assertReadonlyUploadDateAllowed = date => {
  const today = hospitalCalendarDay();
  const yesterday = previousIsoDay(today);
  if (date !== today && date !== yesterday) {
    throw new HttpsError(
      'permission-denied',
      'El visor de carga solo permite revisar recetas de hoy y ayer.'
    );
  }
};

/**
 * @param {PrescriptionFirestore} firestore
 * @param {unknown} requestDate
 * @param {unknown} sourceDate
 * @param {unknown} patientOptionKey
 * @param {unknown} expectedPatientRut
 * @param {unknown} [expectedPatientToken]
 * @param {string | null} [tokenSecret]
 * @returns {Promise<{ sourceDate: string; patient: UploadPatientOption }>}
 */
const resolveUploadPatientOptionForExactDate = async (
  firestore,
  requestDate,
  sourceDate,
  patientOptionKey,
  expectedPatientRut,
  expectedPatientToken = undefined,
  tokenSecret = undefined
) => {
  const resolvedRequestDate = resolveIsoDate(requestDate);
  const resolvedSourceDate = resolveIsoDate(sourceDate);
  assertReadonlyUploadDateAllowed(resolvedRequestDate);
  const canonicalOptions = await resolveUploadPatientOptionsForDate(firestore, resolvedRequestDate);
  if (canonicalOptions.sourceDate !== resolvedSourceDate) {
    throw new HttpsError(
      'failed-precondition',
      'El censo disponible cambió. Actualiza el selector antes de subir.'
    );
  }
  const key = optionalString(patientOptionKey, 128);
  if (!key) {
    throw new HttpsError('invalid-argument', 'La selección de cama/paciente es obligatoria.');
  }
  const selected = canonicalOptions.patientOptions.find(option => option.key === key);
  if (!selected) {
    throw new HttpsError(
      'failed-precondition',
      'La cama o el paciente ya no están disponibles en el censo seleccionado.'
    );
  }
  const currentRut = patientDocumentIdentityKey(selected.patientRut);
  if (!currentRut) {
    throw new HttpsError(
      'failed-precondition',
      'El paciente asociado a la cama cambió. Actualiza el selector antes de subir.'
    );
  }
  const normalizedToken = optionalString(expectedPatientToken, 64);
  if (normalizedToken) {
    const resolvedSecret =
      tokenSecret || (await readPickerTokenSecret(firestore, { requireConfiguredSecret: true }));
    const expectedToken = createPatientIdentityToken({
      sourceDate: resolvedSourceDate,
      key: selected.key,
      patientRut: selected.patientRut,
      secret: resolvedSecret,
    });
    if (!tokensMatchTimingSafe(normalizedToken, expectedToken)) {
      throw new HttpsError(
        'failed-precondition',
        'El paciente asociado a la cama cambió. Actualiza el selector antes de subir.'
      );
    }
    return { sourceDate: resolvedSourceDate, patient: selected };
  }
  const expectedRut = patientDocumentIdentityKey(expectedPatientRut);
  if (!expectedRut || expectedRut !== currentRut) {
    throw new HttpsError(
      'failed-precondition',
      'El paciente asociado a la cama cambió. Actualiza el selector antes de subir.'
    );
  }
  return { sourceDate: resolvedSourceDate, patient: selected };
};

/** @param {PrescriptionFirestore} firestore @param {JsonRecord | null | undefined} payload @param {string | null} [tokenSecret] */
const resolveCanonicalPatientForSubmission = async (
  firestore,
  payload,
  tokenSecret = undefined
) => {
  const bedId = optionalString(payload?.bedId, 32);
  const patientName = optionalString(payload?.patientName, 256);
  const patientRut = optionalString(payload?.patientRut, 32);
  const patientOptionKey = optionalString(payload?.patientOptionKey, 128);
  const patientIdentityToken = optionalString(payload?.patientIdentityToken, 64);

  const canonical = await resolveUploadPatientOptionsForDate(firestore, resolveIsoDate(undefined));
  if (!canonical.patientOptions.length) {
    return { bedId, patientName, patientRut };
  }

  /** @type {UploadPatientOption | null | undefined} */
  let matched = null;
  if (patientIdentityToken) {
    const resolvedSecret =
      tokenSecret || (await readPickerTokenSecret(firestore, { requireConfiguredSecret: true }));
    matched = canonical.patientOptions.find(option => {
      if (patientOptionKey && option.key !== patientOptionKey) return false;
      if (!patientOptionKey && bedId && option.bedId !== bedId) return false;
      const expectedToken = createPatientIdentityToken({
        sourceDate: canonical.sourceDate,
        key: option.key,
        patientRut: option.patientRut,
        secret: resolvedSecret,
      });
      return tokensMatchTimingSafe(patientIdentityToken, expectedToken);
    });
  } else {
    const submittedRutKey = patientDocumentIdentityKey(patientRut);
    matched = canonical.patientOptions.find(option => {
      if (patientOptionKey && option.key !== patientOptionKey) return false;
      if (!bedId || option.bedId !== bedId) return false;
      const optionRutKey = patientDocumentIdentityKey(option.patientRut);
      if (optionRutKey) {
        return Boolean(submittedRutKey) && optionRutKey === submittedRutKey;
      }
      return true;
    });
  }

  if (!matched) {
    throw new HttpsError(
      'failed-precondition',
      'El paciente seleccionado ya no coincide con el censo vigente. Actualiza el selector antes de subir.'
    );
  }

  return {
    bedId: matched.bedId,
    patientName: matched.patientName || patientName,
    patientRut: matched.patientRut || patientRut,
  };
};

/** @param {unknown} createdAt @param {string} isoDate */
const createdAtMatchesIsoDate = (createdAt, isoDate) => {
  if (
    typeof createdAt !== 'string' &&
    typeof createdAt !== 'number' &&
    !(createdAt instanceof Date)
  ) {
    return false;
  }
  const created = new Date(createdAt);
  if (Number.isNaN(created.getTime())) return false;
  return hospitalCalendarDay(created) === isoDate;
};

/** @param {PrescriptionStorage} storage @param {string | null | undefined} storagePath */
const resolveDownloadUrlForStoragePath = (storage, storagePath) =>
  resolveStorageDownloadUrl(storage, storagePath, {
    ensureEmulatorToken: true,
    fallbackToMetadataWithoutSignedUrl: true,
    onSignError: error =>
      console.error('[prescriptions/readonly] failed to sign URL:', redactError(error)),
    onMetadataError: error =>
      console.error('[prescriptions/readonly] failed to resolve metadata:', redactError(error)),
  });

/** @param {PrescriptionStorage} storage @param {JsonRecord | null | undefined} record @returns {Promise<JsonRecord>} */
const attachReadonlyImageUrls = async (storage, record) => {
  const image =
    record?.image && typeof record.image === 'object'
      ? /** @type {JsonRecord} */ (record.image)
      : undefined;
  const fullDownloadUrl = await resolveDownloadUrlForStoragePath(
    storage,
    typeof image?.storagePath === 'string' ? image.storagePath : undefined
  );
  const thumbnailDownloadUrl = await resolveDownloadUrlForStoragePath(
    storage,
    typeof image?.thumbnailStoragePath === 'string' ? image.thumbnailStoragePath : undefined
  );

  return omitUndefined({
    ...(record || {}),
    image: {
      ...(image || {}),
      fullDownloadUrl,
      thumbnailDownloadUrl,
    },
  });
};

/** Minimized readonly projection for QR + PIN callers (initials + bed only; no full name, prescription type, RUT, email/uid, notes, paths or image URLs). @param {JsonRecord | null | undefined} record @returns {JsonRecord} */
const sanitizeReadonlyRecordForPin = record => {
  const image =
    record?.image && typeof record.image === 'object'
      ? /** @type {JsonRecord} */ (record.image)
      : {};
  const uploader =
    record?.uploader && typeof record.uploader === 'object'
      ? /** @type {JsonRecord} */ (record.uploader)
      : {};
  return omitUndefined({
    id: record?.id,
    hospitalId: record?.hospitalId,
    assignmentScope: record?.assignmentScope,
    bedId: record?.bedId,
    patientName: toPatientInitials(record?.patientName),
    image: omitUndefined({
      byteSize: image.byteSize,
      width: image.width,
      height: image.height,
      contentType: image.contentType,
    }),
    uploader: omitUndefined({ source: uploader.source, displayName: uploader.displayName }),
    createdAt: record?.createdAt,
    expiresAt: record?.expiresAt,
  });
};

/** @param {PrescriptionFirestore} firestore @param {PrescriptionStorage} storage @param {string} date @param {{ includeSensitiveData?: boolean }} [options] @returns {Promise<JsonRecord[]>} */
const listPrescriptionRecordsForDate = async (
  firestore,
  storage,
  date,
  { includeSensitiveData = false } = {}
) => {
  const collectionRef = getPrescriptionsRef(firestore);
  const startMs = hospitalDayStart(date);
  const endMs = hospitalDayStart(addCalendarDays(date, 1));
  const filteredQuery =
    typeof collectionRef.where === 'function' && Number.isFinite(startMs) && Number.isFinite(endMs)
      ? collectionRef
          .where('createdAt', '>=', new Date(startMs).toISOString())
          .where('createdAt', '<', new Date(endMs).toISOString())
      : collectionRef;
  const query =
    typeof (
      /** @type {{ limit?: (n: number) => typeof filteredQuery }} */ (filteredQuery).limit
    ) === 'function'
      ? /** @type {{ limit: (n: number) => typeof filteredQuery }} */ (filteredQuery).limit(500)
      : filteredQuery;
  const snapshot = await query.get();
  /** @type {JsonRecord[]} */
  const records = [];
  snapshot.forEach?.(doc => {
    const record = doc.data() || {};
    if (createdAtMatchesIsoDate(record.createdAt, date)) {
      records.push(record);
    }
  });
  records.sort((left, right) =>
    String(right.createdAt || '').localeCompare(String(left.createdAt || ''))
  );
  if (!includeSensitiveData) {
    return records.map(sanitizeReadonlyRecordForPin);
  }
  return Promise.all(records.map(record => attachReadonlyImageUrls(storage, record)));
};

module.exports = {
  assertReadonlyUploadDateAllowed,
  createPatientIdentityToken,
  getAccessConfigRef,
  getFunctionsTelemetryRef,
  getPinLockoutRef,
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
  sanitizeReadonlyRecordForPin,
};
