// The record an authority write persists and returns: patch application, meta, history snapshot.
const { HttpsError } = require('firebase-functions/v2/https');
const { resolveCurrentRevision, toIsoTimestamp } = require('./dailyRecordWriteVersionGuards');
const { CLINICAL_DERIVED_MOVED_FIELDS } = require('../generated/sharedDailyRecordContracts.cjs');
const { isStillWrittenBy, nextFieldWrites } = require('./dailyRecordFieldWrites');
const {
  FORBIDDEN_PATCH_PATH_SEGMENTS,
  isPlainObject,
  normalizeShortString,
} = require('./dailyRecordWriteRequest');

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
const clonePlainValue = value => {
  if (Array.isArray(value)) {
    return /** @type {T} */ (value.map(item => clonePlainValue(item)));
  }

  if (
    value instanceof Date ||
    (value !== null &&
      typeof value === 'object' &&
      typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function')
  ) {
    return value;
  }

  if (isPlainObject(value)) {
    return /** @type {T} */ (
      Object.fromEntries(
        Object.entries(value).map(([key, nestedValue]) => [key, clonePlainValue(nestedValue)])
      )
    );
  }

  return value;
};

/**
 * @param {JsonRecord} target
 * @param {string} path
 * @param {unknown} value
 * @returns {void}
 */
const setValueAtPath = (target, path, value) => {
  const parts = String(path)
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new HttpsError(
      'invalid-argument',
      'Daily record patch paths must be non-empty dot paths.'
    );
  }
  if (parts.some(part => FORBIDDEN_PATCH_PATH_SEGMENTS.has(part))) {
    throw new HttpsError(
      'invalid-argument',
      'Daily record patch path contains a forbidden segment.'
    );
  }

  /** @type {JsonRecord} */
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part];
    if (!isPlainObject(next)) {
      /** @type {JsonRecord} */
      const created = {};
      cursor[part] = created;
      cursor = created;
    } else {
      cursor = next;
    }
  }

  const lastPart = parts[parts.length - 1];
  if (lastPart === undefined) return;
  cursor[lastPart] = value === undefined ? null : clonePlainValue(value);
};

/**
 * @param {{
 *   date: string,
 *   remoteData: DailyRecordDoc | JsonRecord | null | undefined,
 *   patch: JsonRecord,
 * }} params
 * @returns {DailyRecordDoc}
 */
const applyPatchToRecord = ({ date, remoteData, patch }) => {
  /** @type {DailyRecordDoc} */
  const record = clonePlainValue(remoteData || {});
  Object.entries(patch).forEach(([path, value]) => setValueAtPath(record, path, value));
  record.date = date;
  return record;
};

// Campos derivados/históricos por cama que inflan el registro (~17KB, ~13KB y
// ~7,5KB por cama medidos): duplicarlos en cada snapshot de historial es
// cuadrático y no aporta a la auditoría del censo (viven en el registro vigente
// y/o son historiales por sí mismos).
// The first two are the fields phase 1a moves out of the day (clinicalDerivedContract).
const HEAVY_DERIVED_BED_FIELDS = [...CLINICAL_DERIVED_MOVED_FIELDS, 'evaluationScores'];

/**
 * @param {unknown} bed
 * @returns {unknown}
 */
const slimHistoryBed = bed => {
  if (!bed || typeof bed !== 'object' || Array.isArray(bed)) {
    return bed;
  }
  /** @type {JsonRecord} */
  const copy = { .../** @type {JsonRecord} */ (bed) };
  HEAVY_DERIVED_BED_FIELDS.forEach(field => {
    delete copy[field];
  });
  if (
    copy.clinicalCrib &&
    typeof copy.clinicalCrib === 'object' &&
    !Array.isArray(copy.clinicalCrib)
  ) {
    /** @type {JsonRecord} */
    const crib = { .../** @type {JsonRecord} */ (copy.clinicalCrib) };
    HEAVY_DERIVED_BED_FIELDS.forEach(field => {
      delete crib[field];
    });
    copy.clinicalCrib = crib;
  }
  return copy;
};

/**
 * Snapshot de historial adelgazado: conserva la foto auditable del censo
 * (identidad, camas, diagnóstico, movimientos) sin los campos derivados
 * pesados ni el historial Rayen embebido. Nadie lee estos snapshots
 * programáticamente (la restauración de versiones usa conflictSnapshots/).
 *
 * @param {DailyRecordDoc | JsonRecord} record
 * @param {unknown} now
 * @returns {JsonRecord}
 */
const buildSlimHistorySnapshot = (record, now) => {
  /** @type {JsonRecord} */
  const beds = {};
  Object.entries(isPlainObject(record.beds) ? record.beds : {}).forEach(([bedId, bed]) => {
    beds[bedId] = slimHistoryBed(bed);
  });
  /** @type {JsonRecord} */
  const snapshot = {
    ...record,
    beds,
    snapshotTimestamp: now,
    historyCompression: 'slim-v1',
  };
  delete snapshot.rayenSyncHistory;
  return snapshot;
};

/**
 * @param {unknown} record
 * @param {string} path
 * @returns {unknown}
 */
const readValueAtPath = (record, path) =>
  String(path)
    .split('.')
    .reduce(
      /**
       * @param {unknown} current
       * @param {string} segment
       * @returns {unknown}
       */
      (current, segment) => {
        if (!current || typeof current !== 'object') return undefined;
        return /** @type {JsonRecord} */ (current)[segment];
      },
      record
    );

// Keep track of fields that the server, rather than the incoming patch,
// changes while preserving a confirmed episode or applying a rule. A partial
// Firestore update must include those fields as well as the client paths.
/**
 * @param {DailyRecordDoc | JsonRecord} record
 * @returns {Map<string, string | undefined>}
 */
const specialtyFieldSnapshot = record => {
  /** @type {Map<string, string | undefined>} */
  const fields = new Map();
  const recordBeds = isPlainObject(record.beds)
    ? /** @type {Record<string, DailyRecordPatientDoc | undefined>} */ (record.beds)
    : {};
  Object.entries(recordBeds).forEach(([bedId, bed]) => {
    /** @type {Array<['bed' | 'clinicalCrib', unknown]>} */
    const targets = [
      ['bed', bed],
      ['clinicalCrib', bed?.clinicalCrib],
    ];
    for (const [target, patient] of targets) {
      if (!isPlainObject(patient)) continue;
      const prefix = target === 'bed' ? `beds.${bedId}` : `beds.${bedId}.clinicalCrib`;
      for (const field of [
        'specialty',
        'specialtyAssignment',
        'secondarySpecialty',
        'ginecobstetriciaType',
        'deliveryRoute',
        'deliveryDate',
        'deliveryCesareanLabor',
      ]) {
        fields.set(`${prefix}.${field}`, JSON.stringify(patient[field]));
      }
    }
  });
  return fields;
};

/**
 * @param {SyncContractInput | JsonRecord | null | undefined} syncContract
 * @returns {string[]}
 */
const collectChangedPaths = syncContract =>
  Array.isArray(syncContract?.changedPaths)
    ? syncContract.changedPaths
        .filter(
          /** @returns {path is string} */
          path => typeof path === 'string' && Boolean(path.trim())
        )
        .map(path => path.trim())
    : [];

/**
 * `writtenPaths`: the fields this write changes (`*`, the default: the whole day); `writerUid`: the
 * signed-in account that sends it.
 *
 * @param {{
 *   remoteData: DailyRecordDoc | JsonRecord | null | undefined,
 *   syncContract?: SyncContractInput | JsonRecord | null,
 *   now: unknown,
 *   record: DailyRecordDoc | JsonRecord,
 *   writtenPaths?: string[] | null,
 *   fenced?: boolean,
 *   writerUid?: string | null,
 * }} params
 * @returns {JsonRecord & {
 *   revision: number,
 *   lastMutationId: string | null,
 *   lastWriterClientId: string | null,
 *   lastWriterTabId: string | null,
 *   lastChangedPaths: string[],
 *   updatedAt: unknown,
 *   fieldWrites: import('./dailyRecordFieldWrites').FieldWritesMap,
 * }}
 */
const buildNextMeta = ({
  remoteData,
  syncContract,
  now,
  record,
  writtenPaths,
  fenced,
  writerUid,
}) => {
  const mutationId = normalizeShortString(syncContract?.mutationId);
  const clientId = normalizeShortString(syncContract?.clientId);
  const tabId = normalizeShortString(syncContract?.tabId);
  const revision = resolveCurrentRevision(remoteData) + 1;

  return {
    ...(isPlainObject(remoteData?.meta) ? clonePlainValue(remoteData.meta) : {}),
    revision,
    lastMutationId: mutationId || null,
    lastWriterClientId: clientId || null,
    lastWriterTabId: tabId || null,
    lastChangedPaths: collectChangedPaths(syncContract),
    updatedAt: now,
    fieldWrites: nextFieldWrites({
      previousDay: remoteData,
      paths: writtenPaths ?? ['*'],
      record,
      revision,
      mutationId,
      clientId,
      uid: normalizeShortString(writerUid, 128),
      fenced,
    }),
  };
};

/**
 * @param {unknown} value
 * @returns {unknown}
 */
const toClientRecordValue = value => {
  if (Array.isArray(value)) {
    return value.map(toClientRecordValue);
  }

  const timestamp = toIsoTimestamp(value);
  const hasToDate =
    value !== null &&
    typeof value === 'object' &&
    typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function';
  const hasSeconds =
    value !== null &&
    typeof value === 'object' &&
    typeof (/** @type {{ seconds?: unknown }} */ (value).seconds) === 'number' &&
    Number.isFinite(/** @type {{ seconds: number }} */ (value).seconds);
  if (value instanceof Date || hasToDate || hasSeconds) {
    return timestamp;
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [key, toClientRecordValue(nestedValue)])
    );
  }

  return value;
};

/**
 * @param {{
 *   record: unknown,
 *   lastUpdated: unknown,
 *   meta: unknown,
 * }} params
 * @returns {{ lastUpdated: string, meta: JsonRecord, record: JsonRecord } | undefined}
 */
const buildAuthorityRecordState = ({ record, lastUpdated, meta }) => {
  const normalizedLastUpdated = toIsoTimestamp(lastUpdated);
  if (!normalizedLastUpdated || !isPlainObject(meta) || !isPlainObject(record)) return undefined;
  const clientMeta = /** @type {JsonRecord} */ (toClientRecordValue(meta));
  /** @type {JsonRecord} */
  const normalizedMeta = {
    ...clientMeta,
    updatedAt: toIsoTimestamp(meta.updatedAt) || normalizedLastUpdated,
  };
  return {
    lastUpdated: normalizedLastUpdated,
    meta: normalizedMeta,
    record: /** @type {JsonRecord} */ (
      toClientRecordValue({
        ...record,
        lastUpdated: normalizedLastUpdated,
        meta: normalizedMeta,
      })
    ),
  };
};

/**
 * Whether the stored day already holds this request's edit: the day's last write was it, or, as
 * `meta.fieldWrites` tells, the same account (`uid`) and computer wrote it, every path of `values`
 * (each field the request writes, with the value it writes) still holds that very value, and
 * nothing wrote their beds since: another computer saved elsewhere after it, and its answer was
 * lost. A request with another value for a field is never the same edit.
 *
 * @param {{
 *   snapshot: FirestoreDocumentSnapshotLike,
 *   syncContract?: SyncContractInput | JsonRecord | null,
 *   values?: unknown,
 *   uid?: string | null,
 * }} params
 * @returns {boolean}
 */
const hasAlreadyAppliedMutation = ({ snapshot, syncContract, values, uid }) => {
  if (!snapshot.exists) {
    return false;
  }

  const remoteData = snapshot.data();
  const remoteMeta = isPlainObject(remoteData?.meta) ? remoteData.meta : null;
  const remoteMutationId = normalizeShortString(remoteMeta?.lastMutationId);
  const localMutationId = normalizeShortString(syncContract?.mutationId);
  if (remoteMutationId && localMutationId && remoteMutationId === localMutationId) return true;
  return isStillWrittenBy(remoteData, values, {
    mutationId: localMutationId,
    uid: normalizeShortString(uid, 128),
    clientId: normalizeShortString(syncContract?.clientId),
  });
};

/**
 * Compact authority state for delta-capable patch clients: returns the exact committed values for
 * `writtenPaths` alongside `lastUpdated` and `meta` instead of re-sending the entire ~0.5 MB day.
 *
 * @param {{
 *   record: unknown,
 *   lastUpdated: unknown,
 *   meta: unknown,
 *   baseRevision: number,
 *   baseLastUpdated: string,
 *   writtenPaths: string[],
 * }} params
 * @returns {{
 *   lastUpdated: string,
 *   meta: JsonRecord,
 *   delta: { baseRevision: number, baseLastUpdated: string, values: JsonRecord },
 * } | undefined}
 */
const buildAuthorityRecordDeltaState = ({
  record,
  lastUpdated,
  meta,
  baseRevision,
  baseLastUpdated,
  writtenPaths,
}) => {
  const normalizedLastUpdated = toIsoTimestamp(lastUpdated);
  if (
    !normalizedLastUpdated ||
    !isPlainObject(meta) ||
    !isPlainObject(record) ||
    !Number.isSafeInteger(baseRevision) ||
    baseRevision <= 0 ||
    !baseLastUpdated ||
    !Array.isArray(writtenPaths) ||
    writtenPaths.length === 0
  ) {
    return undefined;
  }
  const clientMeta = /** @type {JsonRecord} */ (toClientRecordValue(meta));
  /** @type {JsonRecord} */
  const normalizedMeta = {
    ...clientMeta,
    updatedAt: toIsoTimestamp(meta.updatedAt) || normalizedLastUpdated,
  };
  /** @type {JsonRecord} */
  const values = {};
  for (const path of new Set(writtenPaths)) {
    if (typeof path !== 'string' || !path.trim()) return undefined;
    const finalValue = readValueAtPath(record, path);
    values[path] = finalValue === undefined ? null : toClientRecordValue(finalValue);
  }
  return {
    lastUpdated: normalizedLastUpdated,
    meta: normalizedMeta,
    delta: {
      baseRevision,
      baseLastUpdated,
      values,
    },
  };
};

/**
 * Compact authority state for fullSave clients when the server persisted the incoming record
 * without server-side mutations: returns only `lastUpdated`, `meta`, and `acceptedAsSent: true`
 * (< 1 KB) instead of echoing the entire ~0.5 MB day back over the wire.
 *
 * @param {{
 *   lastUpdated: unknown,
 *   meta: unknown,
 * }} params
 * @returns {{ lastUpdated: string, meta: JsonRecord, acceptedAsSent: true } | undefined}
 */
const buildAuthorityRecordCompactState = ({ lastUpdated, meta }) => {
  const normalizedLastUpdated = toIsoTimestamp(lastUpdated);
  if (!normalizedLastUpdated || !isPlainObject(meta)) return undefined;
  const clientMeta = /** @type {JsonRecord} */ (toClientRecordValue(meta));
  /** @type {JsonRecord} */
  const normalizedMeta = {
    ...clientMeta,
    updatedAt: toIsoTimestamp(meta.updatedAt) || normalizedLastUpdated,
  };
  return {
    lastUpdated: normalizedLastUpdated,
    meta: normalizedMeta,
    acceptedAsSent: true,
  };
};

module.exports = {
  applyPatchToRecord,
  buildAuthorityRecordCompactState,
  buildAuthorityRecordDeltaState,
  buildAuthorityRecordState,
  buildNextMeta,
  buildSlimHistorySnapshot,
  collectChangedPaths,
  hasAlreadyAppliedMutation,
  readValueAtPath,
  setValueAtPath,
  specialtyFieldSnapshot,
};
