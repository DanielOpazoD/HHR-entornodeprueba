// The two daily-record authority callables (Gen 2 southamerica-west1, co-located with Firestore).
const { createSantiagoCallable } = require('../runtime/santiagoCallable');

const assertAuthorizedDailyRecordWriter = params =>
  require('./dailyRecordWritePolicy').assertAuthorizedDailyRecordWriter(params);

const createDailyRecordWriteAuthorityFunctions = ({
  firestore,
  Timestamp,
  FieldValue,
  resolveRoleForEmail,
}) => {
  let cachedFullSaveHandler = null;
  const fullSaveHandler = (data, context) => {
    if (!cachedFullSaveHandler) {
      const { createFullSaveHandler } = require('./dailyRecordFullSaveCallable');
      cachedFullSaveHandler = createFullSaveHandler({ firestore, Timestamp, resolveRoleForEmail });
    }
    return cachedFullSaveHandler(data, context);
  };

  let cachedPatchHandler = null;
  const patchHandler = (data, context) => {
    if (!cachedPatchHandler) {
      const { createPatchHandler } = require('./dailyRecordPatchCallable');
      cachedPatchHandler = createPatchHandler({
        firestore,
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
