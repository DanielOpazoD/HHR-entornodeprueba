const { onCall } = require('firebase-functions/v2/https');
const { resolveFirebaseProjectId } = require('./runtimeConfig');

const SANTIAGO_REGION = 'southamerica-west1';

/**
 * Wraps an existing `(data, context)` callable handler as a native Gen 2 Cloud Function
 * pinned to Santiago (`southamerica-west1`, colocated with Firestore) while preserving
 * the project's legacy App Engine service identity (`<project>@appspot.gserviceaccount.com`).
 *
 * @param {(data: any, context: any) => any} handler
 * @param {{
 *   memory?: '256MiB' | '512MiB' | '1GiB';
 *   cpu?: 'gcf_gen1' | 1;
 *   concurrency?: number;
 *   minInstances?: number;
 *   maxInstances?: number;
 *   timeoutSeconds?: number;
 *   secrets?: string[];
 * }} [options]
 */
const createSantiagoCallable = (handler, options = {}) => {
  const {
    memory = '256MiB',
    concurrency = 1,
    cpu = memory === '1GiB' || concurrency > 1 ? 1 : 'gcf_gen1',
    minInstances = 0,
    maxInstances = 10,
    timeoutSeconds = 60,
    secrets,
  } = options;

  return onCall(
    {
      region: SANTIAGO_REGION,
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      memory,
      cpu,
      concurrency,
      minInstances,
      maxInstances,
      timeoutSeconds,
      ...(secrets ? { secrets } : {}),
    },
    request => handler(request.data, request)
  );
};

module.exports = {
  SANTIAGO_REGION,
  createSantiagoCallable,
};
