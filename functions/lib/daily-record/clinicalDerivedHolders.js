/**
 * Where the phase 1a moved fields live inside a day record: each bed patient and its clinical crib
 * ("holders"), and how clinicalDerivedStore copies, settles or locates them. Pure helpers.
 */
'use strict';

const {
  CLINICAL_DERIVED_MOVED_FIELDS,
  collectClinicalDerivedEpisodes,
} = require('../generated/sharedDailyRecordContracts.cjs');

const MOVED_FIELDS = new Set(CLINICAL_DERIVED_MOVED_FIELDS);

/**
 * @typedef {'bed' | 'clinicalCrib'} ClinicalDerivedTarget
 * @typedef {{
 *   bedId: string,
 *   target: ClinicalDerivedTarget,
 *   clinicalEpisodeId: string,
 * }} ClinicalDerivedEpisodeRef
 * @typedef {{
 *   key: string,
 *   field: string,
 *   whole: boolean,
 * }} ParsedMovedFieldPath
 */

/**
 * @param {unknown} value
 * @returns {value is JsonRecord}
 */
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {unknown} value
 * @param {PropertyKey} key
 * @returns {boolean}
 */
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

/**
 * @param {unknown} value
 * @returns {unknown}
 */
const clonePlainValue = value => {
  if (Array.isArray(value)) return value.map(clonePlainValue);
  if (
    value instanceof Date ||
    (typeof value === 'object' &&
      value !== null &&
      'toDate' in value &&
      typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function')
  ) {
    return value;
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, clonePlainValue(nested)])
    );
  }
  return value;
};

/**
 * @param {string} bedId
 * @param {ClinicalDerivedTarget} target
 * @returns {string}
 */
const holderKey = (bedId, target) => `${bedId}|${target}`;

/**
 * @param {string} bedId
 * @param {ClinicalDerivedTarget} target
 * @returns {string}
 */
const holderPath = (bedId, target) =>
  target === 'bed' ? `beds.${bedId}` : `beds.${bedId}.clinicalCrib`;

/**
 * @param {JsonRecord | null | undefined} record
 * @param {string} bedId
 * @param {ClinicalDerivedTarget} target
 * @returns {JsonRecord | undefined}
 */
const holderOf = (record, bedId, target) => {
  const bed = isPlainObject(record?.beds) ? record.beds[bedId] : undefined;
  const holder = target === 'bed' ? bed : isPlainObject(bed) ? bed.clinicalCrib : undefined;
  return isPlainObject(holder) ? holder : undefined;
};

/**
 * Copy of `record` with `settle(holder, bedId, target)` applied to every bed and clinical crib.
 *
 * @template {JsonRecord} T
 * @param {T} record
 * @param {(holder: JsonRecord, bedId: string, target: ClinicalDerivedTarget) => JsonRecord} settle
 * @returns {T}
 */
const mapHolders = (record, settle) => {
  if (!isPlainObject(record?.beds)) return record;
  /** @type {JsonRecord} */
  const beds = {};
  Object.entries(record.beds).forEach(([bedId, bed]) => {
    if (!isPlainObject(bed)) {
      beds[bedId] = bed;
      return;
    }
    const next = settle(bed, bedId, 'bed');
    beds[bedId] = isPlainObject(bed.clinicalCrib)
      ? { ...next, clinicalCrib: settle(bed.clinicalCrib, bedId, 'clinicalCrib') }
      : next;
  });
  return /** @type {T} */ ({ ...record, beds });
};

/**
 * Copy of `holder` whose moved fields are those of `source`; absent there, absent here.
 *
 * @param {JsonRecord} holder
 * @param {JsonRecord | null | undefined} source
 * @returns {JsonRecord}
 */
const withMovedFieldsOf = (holder, source) => {
  /** @type {JsonRecord} */
  const next = { ...holder };
  CLINICAL_DERIVED_MOVED_FIELDS.forEach(field => {
    if (isPlainObject(source) && hasOwn(source, field))
      next[field] = clonePlainValue(source[field]);
    else delete next[field];
  });
  return next;
};

/**
 * Both moved fields, always present: null stands for "no value" (D2).
 *
 * @param {JsonRecord | null | undefined} holder
 * @returns {JsonRecord}
 */
const movedValues = holder =>
  Object.fromEntries(
    CLINICAL_DERIVED_MOVED_FIELDS.map(field => [
      field,
      isPlainObject(holder) && holder[field] !== undefined ? clonePlainValue(holder[field]) : null,
    ])
  );

/**
 * @param {unknown} holder
 * @returns {boolean}
 */
const embedsMovedField = holder =>
  isPlainObject(holder) && CLINICAL_DERIVED_MOVED_FIELDS.some(field => holder[field] !== undefined);

/**
 * Holders that may own an episode document: a valid id active only once in the day.
 *
 * @param {unknown} record
 * @returns {Map<string, ClinicalDerivedEpisodeRef>}
 */
const splittableHolders = record =>
  new Map(
    /** @type {ClinicalDerivedEpisodeRef[]} */ (
      collectClinicalDerivedEpisodes(record).episodes
    ).map(episode => [holderKey(episode.bedId, episode.target), episode])
  );

/**
 * `beds.<bedId>[.clinicalCrib].<moved field>[...]`, else null.
 *
 * @param {string} path
 * @returns {ParsedMovedFieldPath | null}
 */
const parseMovedFieldPath = path => {
  const parts = String(path)
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);
  if (parts[0] !== 'beds' || !parts[1]) return null;
  /** @type {ClinicalDerivedTarget} */
  const target = parts[2] === 'clinicalCrib' ? 'clinicalCrib' : 'bed';
  const fieldIndex = target === 'bed' ? 2 : 3;
  const field = parts[fieldIndex];
  if (!field || !MOVED_FIELDS.has(field)) return null;
  return {
    key: holderKey(parts[1], target),
    field,
    whole: parts.length === fieldIndex + 1,
  };
};

module.exports = {
  clonePlainValue,
  embedsMovedField,
  hasOwn,
  holderKey,
  holderOf,
  holderPath,
  isPlainObject,
  mapHolders,
  movedValues,
  parseMovedFieldPath,
  splittableHolders,
  withMovedFieldsOf,
};
