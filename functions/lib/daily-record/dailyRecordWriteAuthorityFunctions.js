// The two daily-record authority callables (Gen 2 southamerica-west1, co-located with Firestore).
const { createSantiagoCallable } = require('../runtime/santiagoCallable');

/**
 * @param {{
 *   context: CallableContextLike,
 *   resolveRoleForEmail: ResolveRoleForEmailFn,
 *   requiredRole?: string,
 * }} params
 * @returns {Promise<{ email: string, role: string }>}
 */
const assertAuthorizedDailyRecordWriter = params =>
  require('./dailyRecordWritePolicy').assertAuthorizedDailyRecordWriter(params);

/**
 * @param {{
 *   firestore: FirestoreLike | import('firebase-admin/firestore').Firestore,
 *   Timestamp: FirestoreTimestampStaticLike,
 *   FieldValue: FirestoreFieldValueStaticLike,
 *   resolveRoleForEmail: ResolveRoleForEmailFn,
 * }} deps
 */
const createDailyRecordWriteAuthorityFunctions = ({
  firestore,
  Timestamp,
  FieldValue,
  resolveRoleForEmail,
}) => {
  const db = /** @type {FirestoreLike} */ (/** @type {unknown} */ (firestore));
  /** @type {((data: unknown, context: CallableContextLike) => Promise<unknown>) | null} */
  let cachedFullSaveHandler = null;
  /**
   * @param {unknown} data
   * @param {CallableContextLike} context
   * @returns {Promise<unknown>}
   */
  const fullSaveHandler = (data, context) => {
    if (!cachedFullSaveHandler) {
      const { createFullSaveHandler } = require('./dailyRecordFullSaveCallable');
      cachedFullSaveHandler = createFullSaveHandler({
        firestore: db,
        Timestamp,
        resolveRoleForEmail,
      });
    }
    return cachedFullSaveHandler(data, context);
  };

  /** @type {((data: unknown, context: CallableContextLike) => Promise<unknown>) | null} */
  let cachedPatchHandler = null;
  /**
   * @param {unknown} data
   * @param {CallableContextLike} context
   * @returns {Promise<unknown>}
   */
  const patchHandler = (data, context) => {
    if (!cachedPatchHandler) {
      const { createPatchHandler } = require('./dailyRecordPatchCallable');
      cachedPatchHandler = createPatchHandler({
        firestore: db,
        Timestamp,
        FieldValue,
        resolveRoleForEmail,
      });
    }
    return cachedPatchHandler(data, context);
  };

  return {
    saveDailyRecordWithClinicalAuthoritySantiago: createSantiagoCallable(fullSaveHandler, {
      memory: '1GiB',
      cpu: 1,
      concurrency: 10,
    }),

    patchDailyRecordWithClinicalAuthoritySantiago: createSantiagoCallable(patchHandler, {
      memory: '1GiB',
      cpu: 1,
      concurrency: 20,
    }),
  };
};

module.exports = {
  assertAuthorizedDailyRecordWriter,
  createDailyRecordWriteAuthorityFunctions,
};
