/**
 * Split-write transaction helpers for phase 1a clinicalDerived persistence
 * (phase 1a clinical-derived split: D2, D4, D8, D11 and D14).
 */
'use strict';

const { isDeepStrictEqual } = require('node:util');
const {
  assertPersistedDocumentSize,
  digestValue,
} = require('../rayen/rayenClinicalEnrichmentPolicy');
const {
  clonePlainValue,
  embedsMovedField,
  hasOwn,
  holderKey,
  holderOf,
  holderPath,
  isPlainObject,
  mapHolders,
  movedValues,
  splittableHolders,
  withMovedFieldsOf,
} = require('./clinicalDerivedHolders');
const {
  CLINICAL_DERIVED_COLLECTION,
  CLINICAL_DERIVED_DOC_SCHEMA_VERSION,
  CLINICAL_DERIVED_LAYOUT_FIELD,
  CLINICAL_DERIVED_MOVED_FIELDS,
  overlayClinicalDerived,
} = require('../generated/sharedDailyRecordContracts.cjs');

/** Root field of a run's history copy: each split episode's moved fields before the run (D11). */
const CLINICAL_DERIVED_PREVIOUS_FIELD = 'clinicalDerivedPrevious';
/** History copy of an episode document a split write replaces while it does not count (D14). */
const CLINICAL_DERIVED_DISPLACED_REASON = 'clinical_derived_displaced';

/**
 * @typedef {import('./clinicalDerivedHolders').ClinicalDerivedTarget} ClinicalDerivedTarget
 * @typedef {import('./clinicalDerivedHolders').ClinicalDerivedEpisodeRef} ClinicalDerivedEpisodeRef
 * @typedef {{ version: number, generation: string }} ClinicalDerivedLayout
 * @typedef {
 *   | { status: 'marked', layout: ClinicalDerivedLayout }
 *   | { status: 'marking', layout: ClinicalDerivedLayout }
 *   | { status: 'unsupported', layout: null }
 * } ResolvedWriteLayoutState
 * @typedef {
 *   | { status: 'marked', layout: ClinicalDerivedLayout }
 *   | { status: 'marking', layout: ClinicalDerivedLayout }
 * } SupportedWriteLayoutState
 * @typedef {{ clinicalEpisodeId: string, doc: JsonRecord }} DisplacedClinicalDerivedDoc
 * @typedef {{ ref: FirestoreDocumentRefLike, data: JsonRecord }} DocumentSetWrite
 * @typedef {{
 *   record: JsonRecord,
 *   matchedEpisodeIds: string[],
 *   skippedDuplicateEpisodeIds: string[],
 * }} CombinedClinicalDerivedView
 * @typedef {{
 *   document?: JsonRecord,
 *   embedded?: JsonRecord,
 * }} ClinicalDerivedPreviousEntry
 * @typedef {{
 *   clinicalDerivedLayout: string,
 *   clinicalDerivedSplitEpisodes?: number,
 *   clinicalDerivedEmbeddedEpisodes?: number,
 *   clinicalDerivedOverlaidEpisodes?: number,
 *   clinicalDerivedDisplacedDocs?: number,
 *   clinicalDerivedPreservedEpisodes?: number,
 * }} ClinicalDerivedTelemetry
 * @typedef {(ref: FirestoreDocumentRefLike) => Promise<FirestoreDocumentSnapshotLike>} DocumentGetterFn
 */

/**
 * @param {FirestoreDocumentRefLike} dayRef
 * @param {string} clinicalEpisodeId
 * @returns {FirestoreDocumentRefLike}
 */
const episodeDocRef = (dayRef, clinicalEpisodeId) =>
  dayRef.collection(CLINICAL_DERIVED_COLLECTION).doc(clinicalEpisodeId);

/**
 * Episode documents of any generation by id (null when missing), read in the transaction.
 *
 * @param {{
 *   get: DocumentGetterFn,
 *   getAll?: (refs: FirestoreDocumentRefLike[]) => Promise<FirestoreDocumentSnapshotLike[]>,
 *   dayRef: FirestoreDocumentRefLike,
 *   episodeIds: string[],
 * }} params
 * @returns {Promise<Map<string, JsonRecord | null>>}
 */
const readEpisodeDocs = async ({ get, getAll, dayRef, episodeIds }) => {
  const ids = [...new Set(episodeIds)].sort();
  if (ids.length === 0) return new Map();
  const refs = ids.map(id => episodeDocRef(dayRef, id));
  const snapshots =
    typeof getAll === 'function'
      ? await getAll(refs)
      : await Promise.all(refs.map(ref => get(ref)));
  return new Map(
    ids.map((id, index) => {
      const snapshot = snapshots[index];
      return [id, snapshot?.exists ? snapshot.data() || {} : null];
    })
  );
};

/**
 * Read documents of the written episodes that the overlay (D4) would not use on this layout: a
 * deleted day's leftover, or any other generation, date or schema. Their id is the episode, not
 * the generation, so the split write `set`s over them.
 *
 * @param {{
 *   docs: Map<string, JsonRecord | null>,
 *   episodes: ClinicalDerivedEpisodeRef[],
 *   date: string,
 *   layout: ClinicalDerivedLayout | null,
 * }} params
 * @returns {DisplacedClinicalDerivedDoc[]}
 */
const displacedDocsOf = ({ docs, episodes, date, layout }) =>
  episodes
    .map(({ clinicalEpisodeId }) => ({ clinicalEpisodeId, doc: docs.get(clinicalEpisodeId) }))
    .filter(
      /** @returns {item is DisplacedClinicalDerivedDoc} */
      item =>
        Boolean(item.doc) &&
        !(
          item.doc?.schemaVersion === CLINICAL_DERIVED_DOC_SCHEMA_VERSION &&
          item.doc?.clinicalEpisodeId === item.clinicalEpisodeId &&
          item.doc?.date === date &&
          item.doc?.layoutGeneration === layout?.generation
        )
    );

/**
 * D14: the transaction keeps each displaced document whole in the day's history before replacing
 * it. The copy's id derives from the document's content, so a retried transaction writes the same
 * copy and two different documents never share one.
 *
 * @param {{
 *   dayRef: FirestoreDocumentRefLike,
 *   displaced: DisplacedClinicalDerivedDoc[],
 *   now: unknown,
 * }} params
 * @returns {DocumentSetWrite[]}
 */
const displacedCopyWrites = ({ dayRef, displaced, now }) =>
  displaced.map(({ clinicalEpisodeId, doc }) => {
    /** @type {JsonRecord} */
    const data = {
      snapshotReason: CLINICAL_DERIVED_DISPLACED_REASON,
      snapshotTimestamp: now,
      [CLINICAL_DERIVED_PREVIOUS_FIELD]: {
        [clinicalEpisodeId]: { document: clonePlainValue(doc) },
      },
    };
    assertPersistedDocumentSize(data);
    const id = `clinical-derived-${clinicalEpisodeId}-${digestValue(doc).slice(0, 24)}`;
    return { ref: dayRef.collection('history').doc(id), data };
  });

/**
 * D4 view; a day this write marks has no current documents yet, so it stays as read.
 *
 * @param {JsonRecord} record
 * @param {Map<string, JsonRecord | null>} docsById
 * @returns {CombinedClinicalDerivedView}
 */
const combinedView = (record, docsById) =>
  overlayClinicalDerived(
    record,
    [...docsById]
      .filter(
        /** @returns {entry is [string, JsonRecord]} */
        entry => Boolean(entry[1]) && entry[1]?.clinicalEpisodeId === entry[0]
      )
      .map(([, doc]) => doc)
  );

/**
 * D11 entry of one episode: its document of any generation (a deleted day's leftover included)
 * and, when there is none or the day still embeds a copy, the embedded copy this write deletes.
 *
 * @param {JsonRecord | null | undefined} doc
 * @param {JsonRecord | null | undefined} remoteHolder
 * @returns {ClinicalDerivedPreviousEntry}
 */
const previousEntry = (doc, remoteHolder) => ({
  ...(doc
    ? {
        document: {
          layoutGeneration: doc.layoutGeneration ?? null,
          date: doc.date ?? null,
          ...movedValues(doc),
        },
      }
    : {}),
  ...(!doc || embedsMovedField(remoteHolder) ? { embedded: movedValues(remoteHolder) } : {}),
});

/**
 * Writes shared by the patch and the batch: the history copy of each displaced document (D14),
 * each split episode's full document (D2) with the day revision of this transaction, the marker
 * when this write marks the day, and the run copy (D11).
 *
 * @param {{
 *   state: SupportedWriteLayoutState,
 *   dayRef: FirestoreDocumentRefLike,
 *   date: string,
 *   remoteData: JsonRecord,
 *   docs: Map<string, JsonRecord | null>,
 *   displaced: DisplacedClinicalDerivedDoc[],
 *   episodes: ClinicalDerivedEpisodeRef[],
 *   valuesOf: (episode: ClinicalDerivedEpisodeRef) => JsonRecord | null | undefined,
 *   record: JsonRecord,
 *   deleteField: () => unknown,
 * }} params
 */
const buildSplitWrite = ({
  state,
  dayRef,
  date,
  remoteData,
  docs,
  displaced,
  episodes,
  valuesOf,
  record,
  deleteField,
}) => {
  /**
   * @param {{ now: unknown, mutationId?: string | null }} params
   * @returns {DocumentSetWrite[]}
   */
  const docWrites = ({ now, mutationId }) => [
    ...displacedCopyWrites({ dayRef, displaced, now }),
    ...episodes.map(episode => {
      /** @type {JsonRecord} */
      const data = {
        schemaVersion: CLINICAL_DERIVED_DOC_SCHEMA_VERSION,
        date,
        clinicalEpisodeId: episode.clinicalEpisodeId,
        layoutGeneration: state.layout.generation,
        target: episode.target,
        bedId: episode.bedId,
        dayRevision: /** @type {{ revision?: number }} */ (record.meta).revision,
        updatedAt: now,
        lastMutationId: mutationId || null,
        ...movedValues(valuesOf(episode)),
      };
      assertPersistedDocumentSize(data);
      return { ref: episodeDocRef(dayRef, episode.clinicalEpisodeId), data };
    }),
  ];
  /** @type {Record<string, ClinicalDerivedPreviousEntry>} */
  const previous = Object.fromEntries(
    episodes.map(({ clinicalEpisodeId, bedId, target }) => [
      clinicalEpisodeId,
      previousEntry(docs.get(clinicalEpisodeId), holderOf(remoteData, bedId, target)),
    ])
  );
  const splitKeys = new Set(episodes.map(({ bedId, target }) => holderKey(bedId, target)));
  return {
    /** @type {JsonRecord} */
    marker: state.status === 'marking' ? { [CLINICAL_DERIVED_LAYOUT_FIELD]: state.layout } : {},
    docWrites,
    /**
     * A run copy created by this write carries every split episode. Their embedded values move from
     * the copy's beds into `clinicalDerivedPrevious` instead of being duplicated, so the copy never
     * outweighs the full copy written before the split; the 900 KB check still applies.
     *
     * @param {JsonRecord} copy
     * @returns {JsonRecord}
     */
    withRunPrevious: copy => {
      /** @type {JsonRecord} */
      const data = {
        ...mapHolders(copy, (holder, bedId, target) =>
          splitKeys.has(holderKey(bedId, target)) ? withMovedFieldsOf(holder, null) : holder
        ),
        [CLINICAL_DERIVED_PREVIOUS_FIELD]: previous,
      };
      assertPersistedDocumentSize(data);
      return data;
    },
    /**
     * An existing run copy only gains the episodes it lacks: the run's first value wins. A moved
     * value the copy's beds hold for such an episode, equal to the embedded one this write deletes,
     * leaves the beds as in `withRunPrevious`; a different one is what the run found, and stays.
     *
     * @param {{
     *   transaction: FirestoreTransactionLike,
     *   ref: FirestoreDocumentRefLike,
     *   snapshot: FirestoreDocumentSnapshotLike | null | undefined,
     * }} params
     * @returns {void}
     */
    extendRunCopy: ({ transaction, ref, snapshot }) => {
      const existing = snapshot?.data?.() || {};
      const prior = existing[CLINICAL_DERIVED_PREVIOUS_FIELD];
      /** @type {JsonRecord} */
      const recorded = { ...(isPlainObject(prior) ? prior : {}) };
      const inCopy = new Map(
        [...splittableHolders(existing).values()].map(at => [at.clinicalEpisodeId, at])
      );
      /** @type {JsonRecord} */
      const update = {};
      /** @type {Set<string>} */
      const leaving = new Set();
      Object.keys(previous)
        .filter(id => !hasOwn(recorded, id))
        .forEach(id => {
          const entry = previous[id];
          if (!entry) return;
          recorded[id] = entry;
          update[`${CLINICAL_DERIVED_PREVIOUS_FIELD}.${id}`] = entry;
          const at = inCopy.get(id);
          if (!at) return;
          const holder = holderOf(existing, at.bedId, at.target);
          CLINICAL_DERIVED_MOVED_FIELDS.filter(
            field =>
              holder?.[field] !== undefined &&
              isDeepStrictEqual(holder[field], entry.embedded?.[field])
          ).forEach(field => {
            update[`${holderPath(at.bedId, at.target)}.${field}`] = deleteField();
            leaving.add(`${holderKey(at.bedId, at.target)}|${field}`);
          });
        });
      if (Object.keys(update).length === 0) return;
      assertPersistedDocumentSize({
        ...mapHolders(existing, (holder, bedId, target) =>
          Object.fromEntries(
            Object.entries(holder).filter(
              ([field]) => !leaving.has(`${holderKey(bedId, target)}|${field}`)
            )
          )
        ),
        [CLINICAL_DERIVED_PREVIOUS_FIELD]: recorded,
      });
      transaction.update(ref, update);
    },
  };
};

/**
 * Split counters for functionsTelemetry: an enum and counts, never ids, beds or values.
 *
 * @param {{
 *   state: ResolvedWriteLayoutState,
 *   splitEpisodes: number,
 *   embeddedEpisodes: number,
 *   view: CombinedClinicalDerivedView,
 *   displaced: DisplacedClinicalDerivedDoc[],
 * }} params
 * @returns {ClinicalDerivedTelemetry}
 */
const splitTelemetry = ({ state, splitEpisodes, embeddedEpisodes, view, displaced }) => ({
  clinicalDerivedLayout: state.status,
  clinicalDerivedSplitEpisodes: splitEpisodes,
  clinicalDerivedEmbeddedEpisodes: embeddedEpisodes,
  clinicalDerivedOverlaidEpisodes: view.matchedEpisodeIds.length,
  clinicalDerivedDisplacedDocs: displaced.length,
});

module.exports = {
  CLINICAL_DERIVED_DISPLACED_REASON,
  CLINICAL_DERIVED_PREVIOUS_FIELD,
  buildSplitWrite,
  combinedView,
  displacedDocsOf,
  episodeDocRef,
  readEpisodeDocs,
  splitTelemetry,
};
