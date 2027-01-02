// Validates and normalizes the input of the daily-record authority callables.
const { HttpsError } = require('firebase-functions/v2/https');
const { isPlainObject } = require('../runtime/plainValue');
const { parseSpecialtyIntent } = require('../specialty/specialtyDecisionContract');

/**
 * @typedef {{
 *   presenceOnly?: true,
 *   clinicalEpisodeId?: string,
 *   rut?: string,
 *   patientName?: string,
 *   firstSeenDate?: string,
 *   admissionDate?: string,
 *   admissionTime?: string,
 * }} ConfirmedBedOccupantIdentity
 */
/**
 * @typedef {{
 *   bedId: string,
 *   target: 'bed' | 'clinicalCrib',
 *   confirmedLastUpdated: string,
 *   confirmedOccupant: ConfirmedBedOccupantIdentity | null,
 *   confirmedAssociatedCrib?: ConfirmedBedOccupantIdentity | null,
 * }} ParsedIntentionalBedClear
 */

const FORBIDDEN_PATCH_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

/**
 * @param {unknown} value
 * @param {string} fieldName
 * @returns {string}
 */
const assertStringField = (value, fieldName) => {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpsError('invalid-argument', `Missing required field: ${fieldName}`);
  }

  return value.trim();
};

/**
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
const normalizeOrigin = (value, fallback = 'direct_save') =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : fallback;

/**
 * @param {unknown} value
 * @param {number} [maxLength]
 * @returns {string | undefined}
 */
const normalizeShortString = (value, maxLength = 120) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, maxLength) : undefined;

/**
 * @param {unknown} value
 * @param {string} fieldName
 * @param {{ allowPresenceOnly?: boolean }} [options]
 * @returns {ConfirmedBedOccupantIdentity}
 */
const parseConfirmedBedOccupantIdentity = (
  value,
  fieldName,
  { allowPresenceOnly = false } = {}
) => {
  if (!isPlainObject(value)) {
    throw new HttpsError(
      'invalid-argument',
      `Intentional bed clear requires ${fieldName} to be an occupant identity.`
    );
  }
  const presenceOnly = value.presenceOnly === true;
  if (presenceOnly && !allowPresenceOnly) {
    throw new HttpsError(
      'invalid-argument',
      `Intentional bed clear does not allow presence-only confirmation for ${fieldName}.`
    );
  }
  /** @type {ConfirmedBedOccupantIdentity} */
  const confirmedOccupant = {
    ...(presenceOnly ? { presenceOnly: true } : {}),
    clinicalEpisodeId: normalizeShortString(value.clinicalEpisodeId),
    rut: normalizeShortString(value.rut),
    patientName: normalizeShortString(value.patientName),
    firstSeenDate: normalizeShortString(value.firstSeenDate),
    admissionDate: normalizeShortString(value.admissionDate),
    admissionTime: normalizeShortString(value.admissionTime),
  };
  if (
    !confirmedOccupant.clinicalEpisodeId &&
    !confirmedOccupant.rut &&
    !confirmedOccupant.patientName &&
    !presenceOnly
  ) {
    throw new HttpsError(
      'invalid-argument',
      `Intentional bed clear requires ${fieldName} to be non-empty.`
    );
  }
  return confirmedOccupant;
};

/**
 * @param {unknown} value
 * @returns {ParsedIntentionalBedClear | null}
 */
const parseIntentionalBedClear = value => {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value)) {
    throw new HttpsError('invalid-argument', 'Intentional bed clear metadata must be an object.');
  }
  const bedId = assertStringField(value.bedId, 'intentionalBedClear.bedId');
  /** @type {'bed' | 'clinicalCrib'} */
  const target = value.target === 'clinicalCrib' ? 'clinicalCrib' : 'bed';
  if (value.target !== undefined && value.target !== 'bed' && value.target !== 'clinicalCrib') {
    throw new HttpsError('invalid-argument', 'Intentional bed clear contains an invalid target.');
  }
  const confirmedLastUpdated = assertStringField(
    value.confirmedLastUpdated,
    'intentionalBedClear.confirmedLastUpdated'
  );
  const confirmedOccupant =
    value.confirmedOccupant === undefined || value.confirmedOccupant === null
      ? null
      : parseConfirmedBedOccupantIdentity(
          value.confirmedOccupant,
          'intentionalBedClear.confirmedOccupant'
        );
  /** @type {ConfirmedBedOccupantIdentity | null | undefined} */
  let confirmedAssociatedCrib;
  if (target === 'bed') {
    confirmedAssociatedCrib =
      value.confirmedAssociatedCrib === undefined || value.confirmedAssociatedCrib === null
        ? value.confirmedAssociatedCrib
        : parseConfirmedBedOccupantIdentity(
            value.confirmedAssociatedCrib,
            'intentionalBedClear.confirmedAssociatedCrib',
            { allowPresenceOnly: true }
          );
  }
  if (bedId.includes('.') || FORBIDDEN_PATCH_PATH_SEGMENTS.has(bedId)) {
    throw new HttpsError('invalid-argument', 'Intentional bed clear contains an invalid bed id.');
  }
  return {
    bedId,
    target,
    confirmedLastUpdated,
    confirmedOccupant,
    ...(target === 'bed' ? { confirmedAssociatedCrib } : {}),
  };
};

/**
 * @param {unknown} data
 * @returns {{
 *   date: string,
 *   record: DailyRecordDoc,
 *   mode: 'enforced',
 *   origin: string,
 *   dryRun: boolean,
 *   responseMode: 'full' | 'compact',
 *   syncContract: SyncContractInput | undefined,
 *   expectedLastUpdated: string | undefined,
 * }}
 */
const parsePayload = data => {
  const input = isPlainObject(data) ? data : {};
  const date = assertStringField(input.date, 'date');
  const record = input.record;
  if (!isPlainObject(record)) {
    throw new HttpsError('invalid-argument', 'Daily record payload must be an object.');
  }

  if (record.date !== date) {
    throw new HttpsError(
      'invalid-argument',
      'Daily record payload date does not match request date.'
    );
  }

  return {
    date,
    record: /** @type {DailyRecordDoc} */ (record),
    mode: 'enforced',
    origin: normalizeOrigin(input.origin),
    dryRun: input.dryRun === true,
    responseMode: input.responseMode === 'compact' ? 'compact' : 'full',
    syncContract: isPlainObject(input.syncContract)
      ? /** @type {SyncContractInput} */ (input.syncContract)
      : undefined,
    expectedLastUpdated:
      typeof input.expectedLastUpdated === 'string' ? input.expectedLastUpdated : undefined,
  };
};

/**
 * @param {unknown} value
 * @returns {JsonRecord | undefined}
 */
const parseBaseValues = value => {
  if (value === undefined || value === null) return undefined;
  if (!isPlainObject(value)) {
    throw new HttpsError('invalid-argument', 'Daily record patch baseValues must be an object.');
  }
  for (const key of Object.keys(value)) {
    const parts = String(key)
      .split('.')
      .map(part => part.trim())
      .filter(Boolean);
    if (parts.length === 0 || parts.some(part => FORBIDDEN_PATCH_PATH_SEGMENTS.has(part))) {
      throw new HttpsError(
        'invalid-argument',
        `Daily record patch baseValues path is not allowed: ${String(key).slice(0, 120)}`
      );
    }
  }
  return value;
};

/**
 * @param {unknown} data
 * @returns {{
 *   date: string,
 *   patch: JsonRecord,
 *   mode: 'enforced',
 *   origin: string,
 *   dryRun: boolean,
 *   syncContract: SyncContractInput | undefined,
 *   specialtyIntent: import('../specialty/specialtyDecisionContract').ParsedSpecialtyIntent | null,
 *   intentionalBedClear: ParsedIntentionalBedClear | null,
 *   baseValues: JsonRecord | undefined,
 *   exactCas: boolean,
 *   historyPolicy: 'skip' | 'snapshot',
 *   responseMode: 'full' | 'delta',
 *   expectedLastUpdated: string | undefined,
 * }}
 */
const parsePatchPayload = data => {
  if (data && typeof data === 'object' && Object.hasOwn(data, 'rayenClinicalWriteGuard'))
    throw new HttpsError(
      'failed-precondition',
      'Legacy Rayen clinical write guards are no longer supported.'
    );
  const input = isPlainObject(data) ? data : {};
  const date = assertStringField(input.date, 'date');
  const patch = input.patch;
  const syncContract = isPlainObject(input.syncContract)
    ? /** @type {SyncContractInput} */ (input.syncContract)
    : undefined;
  if (!isPlainObject(patch) || Object.keys(patch).length === 0) {
    throw new HttpsError(
      'invalid-argument',
      'Daily record patch payload must be a non-empty object.'
    );
  }

  return {
    date,
    patch,
    mode: 'enforced',
    origin: normalizeOrigin(input.origin, 'direct_partial_update'),
    dryRun: input.dryRun === true,
    syncContract,
    specialtyIntent: parseSpecialtyIntent(input.specialtyIntent),
    intentionalBedClear: parseIntentionalBedClear(input.intentionalBedClear),
    baseValues: parseBaseValues(input.baseValues),
    exactCas: input.exactCas === true,
    historyPolicy: input.historyPolicy === 'skip' ? 'skip' : 'snapshot',
    responseMode: input.responseMode === 'delta' ? 'delta' : 'full',
    expectedLastUpdated:
      typeof input.expectedLastUpdated === 'string'
        ? input.expectedLastUpdated
        : typeof syncContract?.expectedVersion === 'string'
          ? syncContract.expectedVersion
          : undefined,
  };
};

module.exports = {
  FORBIDDEN_PATCH_PATH_SEGMENTS,
  isPlainObject,
  normalizeShortString,
  parsePatchPayload,
  parsePayload,
};
