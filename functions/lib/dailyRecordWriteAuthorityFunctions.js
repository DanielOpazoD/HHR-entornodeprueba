// The two daily-record authority callables (Gen 2 southamerica-west1, co-located with Firestore).
const { assertAuthorizedDailyRecordWriter } = require('./dailyRecordWritePolicy');
const { createFullSaveHandler } = require('./dailyRecordFullSaveCallable');
const { createPatchHandler } = require('./dailyRecordPatchCallable');
const { createSantiagoCallable } = require('./runtime/santiagoCallable');

const createDailyRecordWriteAuthorityFunctions = ({
  firestore,
  Timestamp,
  FieldValue,
  resolveRoleForEmail,
}) => {
  const fullSaveHandler = createFullSaveHandler({ firestore, Timestamp, resolveRoleForEmail });
  const patchHandler = createPatchHandler({
    firestore,
    Timestamp,
    FieldValue,
    resolveRoleForEmail,
  });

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
