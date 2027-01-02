/**
 * Server side of the per-episode clinical data split (phase 1a,
 * phase 1a clinical-derived split: D5-D8, D11 and D14).
 *
 * The three authority callables only call in here. While no day carries the marker and
 * `HHR_CLINICAL_DERIVED_SPLIT_FROM` is unset every entry point returns null, or the record without
 * a client-sent marker, so nothing else changes until the owner turns the switch on.
 *
 * On a split write (moved fields on a marked day, or on a day this write marks) the server:
 * - reads the written episodes' documents before the transaction's first write;
 * - compares and applies on the combined view (`overlayClinicalDerived`, D4);
 * - persists the day as the remote plus its change, without the written episodes' moved fields,
 *   and each written episode's document in full with `set`;
 * - first keeps in the day's history, whole, a written episode's document that does not count for
 *   the day, such as a deleted day's leftover (D14);
 * - keeps in the run's history copy what each episode had before the run first wrote it (D11).
 */
'use strict';

const crypto = require('node:crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const { movementRestoreRecord } = require('./movementRestoreSources');
const { verifiedAdoptedManualEpisodeId } = require('./dailyRecordClinicalFieldPreservation');
const {
  clonePlainValue,
  embedsMovedField,
  hasOwn,
  holderKey,
  holderOf,
  holderPath,
  isPlainObject,
  mapHolders,
  parseMovedFieldPath,
  splittableHolders,
  withMovedFieldsOf,
} = require('./clinicalDerivedHolders');
const {
  CLINICAL_DERIVED_LAYOUT_FIELD,
  CLINICAL_DERIVED_MOVED_FIELDS,
  CLIENT_RUNTIME_CONTRACT_VERSION_FIELD,
  buildClinicalDerivedLayout,
  collectClinicalDerivedEpisodes,
  isClinicalDerivedDocId,
  meetsClinicalDerivedClientVersion,
  readClinicalDerivedLayout,
} = require('../generated/sharedDailyRecordContracts.cjs');
const {
  CLINICAL_DERIVED_PREVIOUS_FIELD,
  buildSplitWrite,
  combinedView,
  displacedDocsOf,
  readEpisodeDocs,
  splitTelemetry,
} = require('./clinicalDerivedSplitWritePlan');

const CLINICAL_DERIVED_SPLIT_FROM_ENV = 'HHR_CLINICAL_DERIVED_SPLIT_FROM';
const CLINICAL_DERIVED_CLIENT_OUTDATED = 'clinical_derived_client_outdated';
const CLINICAL_DERIVED_LAYOUT_UNSUPPORTED = 'clinical_derived_layout_unsupported';
const CLINICAL_DERIVED_PARTIAL_PATH_UNSUPPORTED = 'clinical_derived_partial_path_unsupported';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @typedef {import('./clinicalDerivedHolders').ClinicalDerivedEpisodeRef} ClinicalDerivedEpisodeRef
 * @typedef {import('./clinicalDerivedSplitWritePlan').ClinicalDerivedLayout} ClinicalDerivedLayout
 * @typedef {import('./clinicalDerivedSplitWritePlan').ResolvedWriteLayoutState} ResolvedWriteLayoutState
 * @typedef {import('./clinicalDerivedSplitWritePlan').SupportedWriteLayoutState} SupportedWriteLayoutState
 * @typedef {import('./clinicalDerivedSplitWritePlan').ClinicalDerivedTelemetry} ClinicalDerivedTelemetry
 * @typedef {import('./clinicalDerivedSplitWritePlan').DocumentGetterFn} DocumentGetterFn
 * @typedef {{
 *   bedId: string,
 *   clinicalCrib?: boolean,
 *   fields: JsonRecord,
 * }} ClinicalBatchTargetLike
 * @typedef {{
 *   date: string,
 *   mutationId?: string | null,
 *   targets: ClinicalBatchTargetLike[],
 * }} ClinicalBatchPayloadLike
 */

/**
 * @param {unknown} value
 * @returns {value is string}
 */
const isIsoCalendarDay = value => {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
};

/**
 * D5: start date of the split, read on every call. Anything but a strict date leaves it off.
 *
 * @returns {string | null}
 */
const readClinicalDerivedSplitFrom = () => {
  const value = process.env[CLINICAL_DERIVED_SPLIT_FROM_ENV];
  return isIsoCalendarDay(value) ? value : null;
};

/**
 * Decided by the target date, never by the run's authority or source date.
 *
 * @param {unknown} date
 * @returns {boolean}
 */
const isClinicalDerivedSplitDate = date => {
  const from = readClinicalDerivedSplitFrom();
  return typeof from === 'string' && isIsoCalendarDay(date) && date >= from;
};

/**
 * Day carries a marker, supported or not: its writes follow the split layout, never the switch.
 *
 * @param {unknown} record
 * @returns {boolean}
 */
const isClinicalDerivedSplitDay = record => readClinicalDerivedLayout(record).status !== 'unmarked';

/**
 * @param {string} reason
 * @param {string} message
 * @returns {HttpsError}
 */
const failedPrecondition = (reason, message) => {
  const error = new HttpsError('failed-precondition', `${reason}: ${message}`);
  // Closed enum for functionsTelemetry (e.g. `client_outdated`); the message never goes there.
  Object.assign(error, { clinicalDerivedRejection: reason.replace(/^clinical_derived_/, '') });
  return error;
};

/** @returns {ClinicalDerivedLayout} */
const freshLayout = () => buildClinicalDerivedLayout(crypto.randomUUID());

/**
 * Layout a moved-field write applies to its target day: the day's own marker (`marked`), a fresh
 * one when this write marks the day (`marking`: unmarked and dated on or after the start), a
 * marker this code does not understand (`unsupported`), or null: embedded, as before the split.
 *
 * @param {{ record: unknown, date: string }} params
 * @returns {ResolvedWriteLayoutState | null}
 */
const resolveWriteLayout = ({ record, date }) => {
  const current = readClinicalDerivedLayout(record);
  if (current.status === 'marked') return { status: 'marked', layout: current.layout };
  if (current.status === 'unsupported') return { status: 'unsupported', layout: null };
  return isClinicalDerivedSplitDate(date) ? { status: 'marking', layout: freshLayout() } : null;
};

/**
 * @param {ResolvedWriteLayoutState} state
 * @returns {SupportedWriteLayoutState}
 */
const assertLayoutSupported = state => {
  if (state.status === 'unsupported') {
    throw failedPrecondition(
      CLINICAL_DERIVED_LAYOUT_UNSUPPORTED,
      'this day uses a clinical data layout this server does not support.'
    );
  }
  return state;
};

// D7: the published minimum client version is only advice; this per-request check is the fence.
/**
 * @param {unknown} data
 * @returns {void}
 */
const assertClientVersion = data => {
  const version = isPlainObject(data) ? data[CLIENT_RUNTIME_CONTRACT_VERSION_FIELD] : undefined;
  if (!meetsClinicalDerivedClientVersion(version)) {
    throw failedPrecondition(
      CLINICAL_DERIVED_CLIENT_OUTDATED,
      'reload the app before writing clinical data on this day.'
    );
  }
};

/**
 * Runs after the idempotency classification, so a confirmed retry never reaches it.
 *
 * @param {{ state: ResolvedWriteLayoutState, data: unknown }} params
 * @returns {SupportedWriteLayoutState}
 */
const assertSplitWriteAccepted = ({ state, data }) => {
  const supported = assertLayoutSupported(state);
  assertClientVersion(data);
  return supported;
};

/** @param {{ FieldValue?: FirestoreFieldValueStaticLike }} [options] */
const createClinicalDerivedStore = ({ FieldValue } = {}) => {
  const deleteField = () => {
    if (typeof FieldValue?.delete !== 'function') {
      throw new Error('clinicalDerived split writes require FieldValue from the factory.');
    }
    return FieldValue.delete();
  };

  /**
   * Guarded patch (Rayen fill in `off` and `shadow`). Null unless the patch writes a moved field on
   * a marked day or on a day it marks. Call after the idempotency check and before any write.
   *
   * @param {{
   *   transaction: FirestoreTransactionLike,
   *   dayRef: FirestoreDocumentRefLike,
   *   date: string,
   *   remoteData: DailyRecordDoc,
   *   patch: JsonRecord,
   *   data: unknown,
   * }} params
   */
  const preparePatchSplit = async ({ transaction, dayRef, date, remoteData, patch, data }) => {
    const writes = Object.keys(patch).flatMap(path => {
      const moved = parseMovedFieldPath(path);
      return moved ? [{ path, moved }] : [];
    });
    if (writes.length === 0) return null;
    const state = resolveWriteLayout({ record: remoteData, date });
    if (!state) return null;
    const supportedState = assertSplitWriteAccepted({ state, data });
    if (writes.some(({ moved }) => !moved.whole)) {
      // Unreachable today: guarded patches take whole fields, and other paths to these fields need
      // the schema-v2 fence, which refuses them. Fail closed with its own reason if that changes.
      throw failedPrecondition(
        CLINICAL_DERIVED_PARTIAL_PATH_UNSUPPORTED,
        'a moved clinical field can only be written whole on this day.'
      );
    }

    const holders = splittableHolders(remoteData);
    const writtenKeys = new Set(writes.map(({ moved }) => moved.key));
    const episodes = [...writtenKeys]
      .map(key => holders.get(key))
      .filter(
        /** @returns {episode is ClinicalDerivedEpisodeRef} */
        episode => Boolean(episode)
      );
    const splitKeys = new Set(episodes.map(({ bedId, target }) => holderKey(bedId, target)));
    const patchedFields = new Set(writes.map(({ moved }) => `${moved.key}|${moved.field}`));
    const docs = await readEpisodeDocs({
      get: reference => transaction.get(reference),
      getAll:
        typeof transaction.getAll === 'function' ? refs => transaction.getAll(...refs) : undefined,
      dayRef,
      episodeIds: episodes.map(episode => episode.clinicalEpisodeId),
    });
    const view = combinedView(remoteData, docs);
    const displaced = displacedDocsOf({ docs, episodes, date, layout: supportedState.layout });

    /**
     * @param {{
     *   patchedRecord: DailyRecordDoc,
     *   now: unknown,
     *   mutationId?: string | null,
     * }} params
     */
    const plan = ({ patchedRecord, now, mutationId }) => {
      const write = buildSplitWrite({
        state: supportedState,
        dayRef,
        date,
        remoteData,
        docs,
        displaced,
        episodes,
        deleteField,
        record: patchedRecord,
        // The patched field takes its new value; the other one keeps the combined value.
        valuesOf: ({ bedId, target }) =>
          Object.fromEntries(
            CLINICAL_DERIVED_MOVED_FIELDS.map(field => [
              field,
              holderOf(
                patchedFields.has(`${holderKey(bedId, target)}|${field}`)
                  ? patchedRecord
                  : view.record,
                bedId,
                target
              )?.[field],
            ])
          ),
      });
      const docWrites = write.docWrites({ now, mutationId });
      return {
        ...write,
        // D8: the day exactly as this update leaves it.
        persistedRecord: /** @type {DailyRecordDoc} */ ({
          ...mapHolders(patchedRecord, (holder, bedId, target) =>
            splitKeys.has(holderKey(bedId, target)) ? withMovedFieldsOf(holder, null) : holder
          ),
          ...write.marker,
        }),
        /**
         * Moves the split paths out of the day update and writes the episode documents.
         *
         * @param {FirestoreTransactionLike} txn
         * @param {JsonRecord} txnUpdate
         * @returns {void}
         */
        apply: (txn, txnUpdate) => {
          writes
            .filter(({ moved }) => splitKeys.has(moved.key))
            .forEach(({ path }) => delete txnUpdate[path]);
          episodes.forEach(({ bedId, target }) => {
            CLINICAL_DERIVED_MOVED_FIELDS.forEach(field => {
              txnUpdate[`${holderPath(bedId, target)}.${field}`] = deleteField();
            });
          });
          Object.assign(txnUpdate, write.marker);
          docWrites.forEach(({ ref, data: docData }) => txn.set(ref, docData));
        },
      };
    };

    return {
      telemetry: splitTelemetry({
        state: supportedState,
        splitEpisodes: episodes.length,
        embeddedEpisodes: writtenKeys.size - episodes.length,
        view,
        displaced,
      }),
      plan,
    };
  };

  /**
   * Clinical batch. Null unless a target writes a moved field on a marked day or on a day the batch
   * marks. Reads the targets' documents right after the day. After the idempotency classification
   * `assertSupported` fails closed on an unknown marker; `assertAccepted` (D7) runs after the
   * canonical no-op, so a request that writes nothing is never fenced.
   *
   * @param {{
   *   get: DocumentGetterFn,
   *   getAll?: (refs: FirestoreDocumentRefLike[]) => Promise<FirestoreDocumentSnapshotLike[]>,
   *   dayRef: FirestoreDocumentRefLike,
   *   remoteData: JsonRecord,
   *   payload: ClinicalBatchPayloadLike,
   * }} params
   */
  const prepareBatchSplit = async ({ get, getAll, dayRef, remoteData, payload }) => {
    const movedKeys = new Set(
      payload.targets
        .filter(target => CLINICAL_DERIVED_MOVED_FIELDS.some(field => hasOwn(target.fields, field)))
        .map(target => holderKey(target.bedId, target.clinicalCrib ? 'clinicalCrib' : 'bed'))
    );
    if (movedKeys.size === 0) return null;
    const state = resolveWriteLayout({ record: remoteData, date: payload.date });
    if (!state) return null;

    const holders = splittableHolders(remoteData);
    const episodes = state.layout
      ? [...movedKeys]
          .map(key => holders.get(key))
          .filter(
            /** @returns {episode is ClinicalDerivedEpisodeRef} */
            episode => Boolean(episode)
          )
      : [];
    const splitKeys = new Set(episodes.map(({ bedId, target }) => holderKey(bedId, target)));
    const docs = await readEpisodeDocs({
      get,
      getAll,
      dayRef,
      episodeIds: episodes.map(episode => episode.clinicalEpisodeId),
    });
    const view = combinedView(remoteData, docs);
    const displaced = displacedDocsOf({ docs, episodes, date: payload.date, layout: state.layout });

    /**
     * @param {{ record: JsonRecord, now: unknown }} params
     */
    const finalize = ({ record, now }) => {
      const supportedState = assertLayoutSupported(state);
      const write = buildSplitWrite({
        state: supportedState,
        dayRef,
        date: payload.date,
        remoteData,
        docs,
        displaced,
        episodes,
        deleteField,
        record,
        valuesOf: ({ bedId, target }) => holderOf(record, bedId, target),
      });
      const docWrites = write.docWrites({ now, mutationId: payload.mutationId });
      // The remote's moved fields everywhere except on the targets that write them: split ones
      // lose them and ones that cannot own a document keep the new embedded value.
      const persisted = mapHolders(record, (holder, bedId, target) => {
        const key = holderKey(bedId, target);
        if (movedKeys.has(key) && !splitKeys.has(key)) return holder;
        return withMovedFieldsOf(
          holder,
          splitKeys.has(key) ? null : holderOf(remoteData, bedId, target)
        );
      });
      return {
        ...write,
        persistedRecord: /** @type {JsonRecord} */ ({ ...persisted, ...write.marker }),
        /**
         * @param {FirestoreTransactionLike} transaction
         * @returns {void}
         */
        writeDocs: transaction => docWrites.forEach(({ ref, data }) => transaction.set(ref, data)),
      };
    };

    return {
      view: view.record,
      telemetry: splitTelemetry({
        state,
        splitEpisodes: episodes.length,
        embeddedEpisodes: movedKeys.size - episodes.length,
        view,
        displaced,
      }),
      assertSupported: () => {
        assertLayoutSupported(state);
      },
      /** @param {unknown} data */
      assertAccepted: data => {
        assertSplitWriteAccepted({ state, data });
      },
      finalize,
    };
  };

  return { preparePatchSplit, prepareBatchSplit };
};

/**
 * @param {JsonRecord} remoteData
 * @param {JsonRecord} incoming
 * @returns {Map<string, JsonRecord>}
 */
const remoteHoldersByEpisode = (remoteData, incoming) => {
  /** @type {Map<string, JsonRecord>} */
  const byEpisode = new Map();
  // Same sources as preserveRayenClinicalFields (a restored movement, then the live census).
  [movementRestoreRecord(remoteData, incoming), remoteData].forEach(source => {
    Object.values(isPlainObject(source?.beds) ? source.beds : {}).forEach(bed => {
      [bed, isPlainObject(bed) ? bed.clinicalCrib : undefined].forEach(holder => {
        if (!isPlainObject(holder)) return;
        const id = String(holder.clinicalEpisodeId ?? '').trim();
        if (isClinicalDerivedDocId(id)) byEpisode.set(id, holder);
      });
    });
  });
  return byEpisode;
};

/**
 * Full save (D3, D5). A client marker never counts. A day created on or after the start gets a
 * fresh marker and no episode documents: what it seeds stays embedded until each episode's first
 * split write, and it keeps a client's own moved fields only from a current client (D7; with the
 * Rayen fence they are the server's carryover instead). An existing marked day keeps the remote
 * marker and takes the moved fields of every episode from the remote by episode id only (a
 * crib<->bed move keeps the id), with or without the fence. An existing unmarked day is never
 * marked. Runs after the idempotency check.
 *
 * @param {{
 *   snapshotExists: boolean,
 *   remoteData: DailyRecordDoc,
 *   incoming: DailyRecordDoc,
 *   record: DailyRecordDoc,
 *   date: string,
 *   data: unknown,
 *   keepsClientMovedFields: boolean,
 * }} params
 * @returns {{ record: DailyRecordDoc, telemetry: ClinicalDerivedTelemetry | null }}
 */
const settleClinicalDerivedFullSave = ({
  snapshotExists,
  remoteData,
  incoming,
  record,
  date,
  data,
  keepsClientMovedFields,
}) => {
  /** @type {DailyRecordDoc} */
  const next = { ...record };
  delete next[CLINICAL_DERIVED_LAYOUT_FIELD];
  if (!snapshotExists) {
    if (!isClinicalDerivedSplitDate(date)) return { record: next, telemetry: null };
    const beds = Object.values(isPlainObject(next.beds) ? next.beds : {});
    if (
      keepsClientMovedFields &&
      beds.some(
        bed =>
          embedsMovedField(bed) ||
          embedsMovedField(isPlainObject(bed) ? bed.clinicalCrib : undefined)
      )
    ) {
      assertClientVersion(data);
    }
    next[CLINICAL_DERIVED_LAYOUT_FIELD] = freshLayout();
    return { record: next, telemetry: { clinicalDerivedLayout: 'marking' } };
  }
  const layout = readClinicalDerivedLayout(remoteData);
  if (layout.status === 'unmarked') return { record: next, telemetry: null };

  const remoteHolders = remoteHoldersByEpisode(remoteData, incoming);
  let preservedEpisodes = 0;
  const settled = mapHolders(next, holder => {
    const id = String(holder.clinicalEpisodeId ?? '').trim();
    // Holders that cannot own a document keep the established (embedded) result.
    if (!isClinicalDerivedDocId(id)) return holder;
    preservedEpisodes += 1;
    const adoptedId = verifiedAdoptedManualEpisodeId(holder);
    const adoptedRemote = adoptedId ? remoteHolders.get(adoptedId) : undefined;
    const remoteMatch =
      remoteHolders.get(id) ??
      (adoptedRemote && !String(adoptedRemote.rut ?? '').trim() ? adoptedRemote : undefined);
    return withMovedFieldsOf(holder, remoteMatch);
  });
  return {
    record: {
      ...settled,
      [CLINICAL_DERIVED_LAYOUT_FIELD]: clonePlainValue(remoteData[CLINICAL_DERIVED_LAYOUT_FIELD]),
    },
    telemetry: {
      clinicalDerivedLayout: layout.status,
      clinicalDerivedPreservedEpisodes: preservedEpisodes,
    },
  };
};

/**
 * Creation: the prior day as the trusted carryover must see it, with its documents overlaid when
 * it is marked. Read before the first write of the transaction.
 *
 * @param {{
 *   transaction: FirestoreTransactionLike,
 *   priorRef: FirestoreDocumentRefLike,
 *   priorData: DailyRecordDoc | undefined,
 * }} params
 * @returns {Promise<DailyRecordDoc | undefined>}
 */
const readPriorDayForCarryover = async ({ transaction, priorRef, priorData }) => {
  const layout = readClinicalDerivedLayout(priorData);
  if (layout.status === 'unmarked') return priorData;
  if (layout.status === 'unsupported') {
    throw failedPrecondition(
      CLINICAL_DERIVED_LAYOUT_UNSUPPORTED,
      'the previous day uses a clinical data layout this server does not support.'
    );
  }
  const docs = await readEpisodeDocs({
    get: reference => transaction.get(reference),
    getAll:
      typeof transaction.getAll === 'function' ? refs => transaction.getAll(...refs) : undefined,
    dayRef: priorRef,
    episodeIds: /** @type {ClinicalDerivedEpisodeRef[]} */ (
      collectClinicalDerivedEpisodes(priorData).episodes
    ).map(episode => episode.clinicalEpisodeId),
  });
  return /** @type {DailyRecordDoc} */ (combinedView(priorData || {}, docs).record);
};

module.exports = {
  CLINICAL_DERIVED_SPLIT_FROM_ENV,
  CLINICAL_DERIVED_PREVIOUS_FIELD,
  CLINICAL_DERIVED_CLIENT_OUTDATED,
  CLINICAL_DERIVED_LAYOUT_UNSUPPORTED,
  CLINICAL_DERIVED_PARTIAL_PATH_UNSUPPORTED,
  createClinicalDerivedStore,
  isClinicalDerivedSplitDate,
  isClinicalDerivedSplitDay,
  readClinicalDerivedSplitFrom,
  readPriorDayForCarryover,
  remoteHoldersByEpisode,
  settleClinicalDerivedFullSave,
};
