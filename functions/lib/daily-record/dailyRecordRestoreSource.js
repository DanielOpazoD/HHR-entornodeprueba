const { HttpsError } = require('firebase-functions/v2/https');
const { isCalendarDay } = require('../hospitalCalendarDay');
const {
  readClinicalDerivedLayout,
  findStaleClinicalDerivedEpisodeIds,
  collectClinicalDerivedEpisodes,
} = require('../generated/sharedDailyRecordContracts.cjs');

/**
 * @typedef {{ date: string, backupId: string, readTime?: undefined }
 *   | { date: string, readTime: string, backupId?: undefined }
 * } ParsedRestoreSource
 */
/** @typedef {{ id: string, data: JsonRecord }} RestoreEpisodeDocument */
/** @typedef {{ record: DailyRecordDoc, docs: RestoreEpisodeDocument[] }} RestoreState */
/**
 * @typedef {{
 *   earliestVersionTime?: unknown,
 *   pointInTimeRecoveryEnablement?: unknown,
 * }} FirestoreDatabaseMetadata
 */
/**
 * @typedef {(FirestoreLike & { projectId?: string, databaseId?: string })
 *   | import('firebase-admin/firestore').Firestore
 * } AdminFirestoreLike
 */

const TTL_MS = 48 * 60 * 60 * 1000;
/**
 * @param {import('firebase-functions/v2/https').FunctionsErrorCode} code
 * @param {string} message
 * @returns {never}
 */
const fail = (code, message) => {
  throw new HttpsError(code, message);
};
/**
 * @param {unknown} value
 * @returns {string | null}
 */
const iso = value => {
  const date =
    value !== null &&
    typeof value === 'object' &&
    typeof (/** @type {{ toDate?: unknown }} */ (value).toDate) === 'function'
      ? /** @type {FirestoreTimestampLike} */ (value).toDate()
      : value instanceof Date || typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : new Date(Number.NaN);
  return value && Number.isFinite(date.getTime()) ? date.toISOString() : null;
};

/**
 * @param {unknown} data
 * @param {number} now
 * @returns {ParsedRestoreSource}
 */
const parseRestoreSource = (data, now) => {
  const input =
    data !== null && typeof data === 'object' && !Array.isArray(data)
      ? /** @type {JsonRecord} */ (data)
      : {};
  const date = input.date;
  if (typeof date !== 'string' || !isCalendarDay(date))
    fail('invalid-argument', 'La fecha del censo debe ser una fecha válida AAAA-MM-DD.');
  if (input.backupId !== undefined) {
    if (
      input.readTime !== undefined ||
      typeof input.backupId !== 'string' ||
      !/^restore_[A-Za-z0-9_-]{1,120}$/.test(input.backupId)
    )
      fail('invalid-argument', 'Seleccione un momento o una copia previa válida.');
    return { date, backupId: input.backupId };
  }
  const readTime = input.readTime;
  const normalizedReadTime = typeof readTime === 'string' ? iso(readTime) : null;
  if (
    typeof readTime !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?Z$/.test(readTime) ||
    !normalizedReadTime
  )
    fail('invalid-argument', 'El momento debe ser un minuto completo en UTC.');
  if (normalizedReadTime !== readTime.replace(/(?:\.000)?Z$/, '.000Z'))
    fail('invalid-argument', 'El momento no corresponde a una fecha válida.');
  const millis = Date.parse(readTime);
  if (millis > now || millis < now - 7 * 24 * 60 * 60 * 1000)
    fail('out-of-range', 'El momento está en el futuro o fuera de los siete días de recuperación.');
  return { date, readTime: normalizedReadTime };
};

// The only PITR-dependent port. Never substitutes a failed read with an empty day.
/**
 * @param {{
 *   firestore: AdminFirestoreLike,
 *   Timestamp: FirestoreTimestampStaticLike,
 *   readDatabase: () => Promise<FirestoreDatabaseMetadata>,
 * }} params
 * @returns {(ref: FirestoreDocumentRefLike, readTime: string) => Promise<{
 *   record: DailyRecordDoc | undefined,
 *   docs: RestoreEpisodeDocument[],
 * }>}
 */
const createDailyRecordPitrReader =
  ({ firestore, Timestamp, readDatabase }) =>
  async (ref, readTime) => {
    const db = /** @type {FirestoreLike} */ (/** @type {unknown} */ (firestore));
    const database = await readDatabase();
    const earliest = iso(database.earliestVersionTime);
    if (
      database.pointInTimeRecoveryEnablement !== 'POINT_IN_TIME_RECOVERY_ENABLED' ||
      !earliest ||
      Date.parse(readTime) < Date.parse(earliest)
    )
      fail('out-of-range', 'Ese momento no está disponible en la ventana real de recuperación.');
    return db.runTransaction(
      async transaction => {
        const day = await transaction.get(ref);
        if (!day.exists) fail('not-found', 'El censo no existía en ese momento.');
        const episodes = await transaction.get(ref.collection('clinicalDerived'));
        return {
          record: /** @type {DailyRecordDoc | undefined} */ (day.data()),
          docs: episodes.docs.map(doc => ({ id: doc.id, data: doc.data() || {} })),
        };
      },
      { readOnly: true, readTime: Timestamp.fromDate(new Date(readTime)) }
    );
  };

/**
 * @param {AdminFirestoreLike} firestore
 * @returns {Promise<FirestoreDatabaseMetadata>}
 */
const readDatabaseMetadata = async firestore => {
  const { applicationDefault } = require('firebase-admin/app');
  const tokenResponse = await applicationDefault().getAccessToken();
  const accessToken = tokenResponse?.access_token;
  if (typeof accessToken !== 'string' || !accessToken) {
    throw new Error('Failed to obtain Application Default Credentials access token.');
  }
  const firestoreMeta = /** @type {{ projectId?: string, databaseId?: string }} */ (firestore);
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    String(firestoreMeta.projectId || '')
  )}/databases/${encodeURIComponent(String(firestoreMeta.databaseId || ''))}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Firestore database metadata lookup failed (HTTP ${response.status}).`);
  }
  return /** @type {Promise<FirestoreDatabaseMetadata>} */ (response.json());
};

/**
 * @param {FirestoreLike} firestore
 * @param {FirestoreDocumentRefLike} ref
 * @param {string} backupId
 * @param {number} now
 * @returns {Promise<{ record: DailyRecordDoc | undefined, docs: RestoreEpisodeDocument[] }>}
 */
const readRestoreBackup = async (firestore, ref, backupId, now) =>
  firestore.runTransaction(
    async transaction => {
      const backup = await transaction.get(ref.collection('conflictSnapshots').doc(backupId));
      const data = backup.data();
      const expireAtIso = iso(data?.expireAt);
      if (
        !backup.exists ||
        data?.snapshotType !== 'daily_restore_day' ||
        !expireAtIso ||
        Date.parse(expireAtIso) <= now
      )
        fail('not-found', 'La copia previa no está disponible o ya venció.');
      /** @type {RestoreEpisodeDocument[]} */
      const docs = [];
      const episodeBackupIds = Array.isArray(data.episodeBackupIds) ? data.episodeBackupIds : [];
      const episodeRefs = episodeBackupIds.map(id =>
        ref.collection('conflictSnapshots').doc(String(id))
      );
      const txWithBatch =
        /** @type {typeof transaction & { getAll?: (...refs: unknown[]) => Promise<unknown[]> }} */ (
          transaction
        );
      const pieces =
        episodeRefs.length === 0
          ? []
          : typeof txWithBatch.getAll === 'function'
            ? /** @type {Awaited<ReturnType<typeof transaction.get>>[]} */ (
                await txWithBatch.getAll(...episodeRefs)
              )
            : await Promise.all(episodeRefs.map(pieceRef => transaction.get(pieceRef)));
      for (const piece of pieces) {
        const value = piece.data();
        if (
          !piece.exists ||
          value?.snapshotType !== 'daily_restore_episode' ||
          value.backupId !== backupId ||
          !value.document ||
          typeof value.document !== 'object' ||
          Array.isArray(value.document)
        )
          fail('failed-precondition', 'La copia previa está incompleta. No se restauró.');
        docs.push({
          id: String(value.episodeId),
          data: /** @type {JsonRecord} */ (value.document),
        });
      }
      return { record: /** @type {DailyRecordDoc | undefined} */ (data.record), docs };
    },
    { readOnly: true }
  );

/**
 * @param {{ record?: DailyRecordDoc | null, docs: RestoreEpisodeDocument[] } | null | undefined} state
 * @param {string} date
 * @param {{ requireCoherentEpisodes?: boolean }} [options]
 * @returns {RestoreState}
 */
const validateRestoreState = (state, date, { requireCoherentEpisodes = true } = {}) => {
  if (
    !state?.record ||
    state.record.date !== date ||
    !state.record.beds ||
    !Array.isArray(state.record.discharges) ||
    !Array.isArray(state.record.transfers) ||
    !Array.isArray(state.record.cma) ||
    !iso(state.record.lastUpdated) ||
    readClinicalDerivedLayout(state.record).status === 'unsupported'
  )
    fail('failed-precondition', 'El censo no tiene una estructura o versión restaurable.');
  const validatedState = /** @type {RestoreState} */ (state);
  if (!requireCoherentEpisodes) return validatedState;
  const layout = readClinicalDerivedLayout(state.record);
  if (
    findStaleClinicalDerivedEpisodeIds(
      state.record,
      state.docs.map(doc => doc.data)
    ).length ||
    collectClinicalDerivedEpisodes(state.record).duplicateEpisodeIds.length ||
    state.docs.some(
      ({ id, data }) =>
        layout.status === 'marked' &&
        data.layoutGeneration === layout.layout.generation &&
        (data.date !== date || data.clinicalEpisodeId !== id || data.schemaVersion !== 1)
    )
  )
    fail(
      'failed-precondition',
      'Los documentos por episodio no corresponden a una versión coherente del día.'
    );
  return validatedState;
};
module.exports = {
  TTL_MS,
  fail,
  iso,
  parseRestoreSource,
  createDailyRecordPitrReader,
  readDatabaseMetadata,
  readRestoreBackup,
  validateRestoreState,
};
