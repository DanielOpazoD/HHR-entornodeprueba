const { HttpsError } = require('firebase-functions/v2/https');
const { randomUUID } = require('node:crypto');
const { getHospitalRef } = require('../runtime/runtimeConfig');
const { createSantiagoCallable } = require('../runtime/santiagoCallable');
const { requireAuthenticatedEmail } = require('../auth/authPolicies');
const { isAdminRole } = require('../auth/rolePredicates');
const {
  readClinicalDerivedLayout,
  buildClinicalDerivedLayout,
} = require('../generated/sharedDailyRecordContracts.cjs');
const { resolveCurrentRevision } = require('./dailyRecordWriteVersionGuards');
const { summarizeRestoreState } = require('./dailyRecordRestoreSummary');
const {
  TTL_MS,
  fail,
  iso,
  parseRestoreSource,
  createDailyRecordPitrReader,
  readDatabaseMetadata,
  readRestoreBackup,
  validateRestoreState,
} = require('./dailyRecordRestoreSource');

/** @typedef {import('./dailyRecordRestoreSource').AdminFirestoreLike} AdminFirestoreLike */
/** @typedef {import('./dailyRecordRestoreSource').ParsedRestoreSource} ParsedRestoreSource */
/** @typedef {import('./dailyRecordRestoreSource').RestoreEpisodeDocument} RestoreEpisodeDocument */
/** @typedef {import('./dailyRecordRestoreSource').RestoreState} RestoreState */
/**
 * @typedef {{
 *   data: JsonRecord,
 *   context: CallableContextLike,
 *   email: string,
 *   source: ParsedRestoreSource,
 *   hospital: FirestoreDocumentRefLike,
 *   ref: FirestoreDocumentRefLike,
 * }} RestoreHandlerContext
 */

// Refuse large atomic replacements before staging a write. Never split a clinical restore into
// independently committed batches. Includes backups, payload and headroom for index/protobuf bytes.
/**
 * @param {Array<{ ref?: FirestoreDocumentRefLike, data: JsonRecord }>} writes
 * @returns {void}
 */
const assertRestoreSize = writes => {
  if (
    writes.length > 200 ||
    writes.some(({ data }) => Buffer.byteLength(JSON.stringify(data)) > 900_000) ||
    writes.reduce((bytes, { data }) => bytes + Buffer.byteLength(JSON.stringify(data)), 0) >
      4_000_000
  )
    fail(
      'resource-exhausted',
      'El respaldo supera el tamaño seguro de una restauración atómica. Consulte el runbook.'
    );
};

/**
 * @param {{
 *   firestore: AdminFirestoreLike,
 *   Timestamp: FirestoreTimestampStaticLike,
 *   resolveRoleForEmail: ResolveRoleForEmailFn,
 *   readHistorical?: (
 *     ref: FirestoreDocumentRefLike,
 *     readTime: string
 *   ) => Promise<{ record?: DailyRecordDoc | null, docs: RestoreEpisodeDocument[] }>,
 *   clock?: () => number,
 * }} deps
 */
const createDailyRecordRestoreFunctions = ({
  firestore,
  Timestamp,
  resolveRoleForEmail,
  readHistorical = createDailyRecordPitrReader({
    firestore,
    Timestamp,
    readDatabase: () => readDatabaseMetadata(firestore),
  }),
  clock = Date.now,
}) => {
  const db = /** @type {FirestoreLike} */ (/** @type {unknown} */ (firestore));
  /**
   * @template T
   * @param {(params: RestoreHandlerContext) => Promise<T>} handler
   * @returns {(data: unknown, context: CallableContextLike) => Promise<T>}
   */
  const wrapRestoreHandler = handler => async (data, context) => {
    const email = requireAuthenticatedEmail(context);
    if (!isAdminRole(await resolveRoleForEmail(email, context)))
      fail('permission-denied', 'Solo un administrador puede restaurar un censo.');
    // PITR emergency recovery is explicitly exempt from the 60-day historical write freeze.
    const source = parseRestoreSource(data, clock());
    const hospital = getHospitalRef(db);
    const ref = hospital.collection('dailyRecords').doc(source.date);
    const inputData =
      data !== null && typeof data === 'object' && !Array.isArray(data)
        ? /** @type {JsonRecord} */ (data)
        : {};
    try {
      return await handler({ data: inputData, context, email, source, hospital, ref });
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      // Never return raw SDK exceptions or clinical payloads.
      fail(
        'unavailable',
        'No se pudo completar la operación. Vuelva a consultar el estado antes de continuar.'
      );
    }
  };
  /**
   * @param {(data: unknown, context: CallableContextLike) => Promise<unknown>} wrapped
   */
  const santiagoCallable = wrapped =>
    createSantiagoCallable(wrapped, {
      memory: '1GiB',
      cpu: 1,
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 540,
    });
  /**
   * @param {FirestoreDocumentRefLike} ref
   * @param {ParsedRestoreSource} source
   * @returns {Promise<RestoreState>}
   */
  const selectedState = async (ref, source) =>
    validateRestoreState(
      source.backupId !== undefined
        ? await readRestoreBackup(db, ref, source.backupId, clock())
        : await readHistorical(ref, source.readTime),
      source.date
    );
  /**
   * @param {FirestoreTransactionLike} transaction
   * @param {FirestoreDocumentRefLike} ref
   * @param {string} date
   * @returns {Promise<RestoreState>}
   */
  const currentState = async (transaction, ref, date) => {
    const day = await transaction.get(ref);
    if (!day.exists) fail('not-found', 'El censo actual no existe. No se puede reemplazar.');
    const episodes = await transaction.get(ref.collection('clinicalDerived'));
    return validateRestoreState(
      {
        record: /** @type {DailyRecordDoc | undefined} */ (day.data()),
        docs: episodes.docs.map(doc => ({ id: doc.id, data: doc.data() || {} })),
      },
      date,
      { requireCoherentEpisodes: false }
    );
  };
  const previewHandler = wrapRestoreHandler(async ({ source, ref }) => {
    const selected = await selectedState(ref, source);
    const current = await db.runTransaction(tx => currentState(tx, ref, source.date), {
      readOnly: true,
    });
    return {
      ...source,
      current: summarizeRestoreState(current),
      selected: summarizeRestoreState(selected),
    };
  });
  const restoreHandler = wrapRestoreHandler(
    async ({ data, context, email, source, hospital, ref }) => {
      if (data.confirmationDate !== source.date)
        fail('invalid-argument', 'Escriba la fecha exacta del censo para confirmar.');
      if (typeof data.expectedLastUpdated !== 'string' || !iso(data.expectedLastUpdated))
        fail('invalid-argument', 'Falta la versión actual que se mostró en la comparación.');
      const selected = await selectedState(ref, source);
      const backupId = `restore_${randomUUID()}`;
      const snapshots = ref.collection('conflictSnapshots');
      const auditRef = hospital.collection('auditLogs').doc();
      return db.runTransaction(async transaction => {
        const current = await currentState(transaction, ref, source.date);
        const currentLastUpdatedIso = iso(current.record.lastUpdated);
        if (!currentLastUpdatedIso || currentLastUpdatedIso !== data.expectedLastUpdated)
          fail('aborted', 'El censo cambió desde la comparación. Consulte y revise nuevamente.');
        const timestamp = Timestamp.fromMillis(
          Math.max(clock(), Date.parse(currentLastUpdatedIso) + 1)
        );
        const expireAt = Timestamp.fromMillis(timestamp.toMillis() + TTL_MS);
        const revision = resolveCurrentRevision(current.record) + 1;
        /** @type {JsonRecord} */
        const next = {
          ...selected.record,
          lastUpdated: timestamp,
          meta: {
            ...current.record.meta,
            revision,
            updatedAt: timestamp,
            lastMutationId: backupId,
            lastMutationDigest: null,
            lastWriterClientId: null,
            lastWriterTabId: null,
            lastChangedPaths: ['*'],
          },
        };
        const layout = readClinicalDerivedLayout(selected.record);
        const generation = randomUUID();
        if (layout.status === 'marked')
          next.clinicalDerivedLayout = buildClinicalDerivedLayout(generation);
        const episodeBackupIds = current.docs.map((_, index) => `${backupId}_ep_${index}`);
        /** @type {Array<{ ref: FirestoreDocumentRefLike, data: JsonRecord }>} */
        const writes = [
          {
            ref: snapshots.doc(backupId),
            data: {
              snapshotType: 'daily_restore_day',
              origin: 'remote_premerge',
              conflictId: backupId,
              snapshotTimestamp: timestamp,
              expireAt,
              sourceLastUpdated: current.record.lastUpdated,
              sourceRevision: resolveCurrentRevision(current.record),
              record: current.record,
              episodeBackupIds,
            },
          },
          ...current.docs.map(({ id, data: document }, index) => ({
            ref: snapshots.doc(episodeBackupIds[index] || `${backupId}_ep_${index}`),
            data: {
              snapshotType: 'daily_restore_episode',
              backupId,
              episodeId: id,
              document,
              snapshotTimestamp: timestamp,
              expireAt,
            },
          })),
          ...selected.docs.map(({ id, data: document }) => ({
            ref: ref.collection('clinicalDerived').doc(id),
            data:
              layout.status === 'marked' &&
              document.layoutGeneration === layout.layout.generation &&
              document.date === source.date
                ? { ...document, layoutGeneration: generation, dayRevision: revision }
                : document,
          })),
          { ref, data: next },
          {
            ref: auditRef,
            data: {
              id: auditRef.id,
              timestamp: timestamp.toDate().toISOString(),
              userId: email,
              userDisplayName: email,
              userUid: context.auth?.uid || '',
              action: 'CONFLICT_VERSION_RESTORED',
              entityType: 'dailyRecord',
              entityId: source.date,
              recordDate: source.date,
              summary: 'Censo completo restaurado por administrador',
              details: {
                event: 'daily_record_restored',
                source,
                backupId,
                revision,
                current: summarizeRestoreState(current),
                selected: summarizeRestoreState(selected),
              },
            },
          },
        ];
        assertRestoreSize(writes);
        // All reads and validation have completed. A backup/audit failure aborts the entire commit.
        writes.forEach(write => transaction.set(write.ref, write.data));
        return {
          success: true,
          date: source.date,
          lastUpdated: timestamp.toDate().toISOString(),
          revision,
          backupId,
          backupExpiresAt: expireAt.toDate().toISOString(),
        };
      });
    }
  );
  return {
    previewDailyRecordRestoreSantiago: santiagoCallable(previewHandler),
    restoreDailyRecordSantiago: santiagoCallable(restoreHandler),
  };
};
module.exports = { createDailyRecordRestoreFunctions, assertRestoreSize };
