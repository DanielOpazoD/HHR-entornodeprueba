const { onCall } = require('firebase-functions/v2/https');
const { resolveAllowedCorsOrigins } = require('../http/santiagoHttpBoundary');
const { resolveFirebaseProjectId } = require('./runtimeConfig');

const SANTIAGO_REGION = 'southamerica-west1';

/**
 * Progressive App Check enforcement for Gen 2 callables. Defaults to `false` so deferred client
 * App Check activation on strict hospital proxies cannot lock out clinical shifts until Console
 * metrics confirm valid token coverage and `HHR_ENFORCE_APP_CHECK=true` is enabled.
 *
 * @param {boolean | undefined} override
 * @returns {boolean}
 */
const resolveEnforceAppCheck = override =>
  typeof override === 'boolean' ? override : process.env.HHR_ENFORCE_APP_CHECK === 'true';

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
 *   enforceAppCheck?: boolean;
 *   cors?: Array<string | RegExp> | string | RegExp | boolean;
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
    enforceAppCheck: enforceAppCheckOption,
    cors = resolveAllowedCorsOrigins(),
  } = options;
  const enforceAppCheck = resolveEnforceAppCheck(enforceAppCheckOption);

  return onCall(
    {
      region: SANTIAGO_REGION,
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      cors,
      memory,
      cpu,
      concurrency,
      minInstances,
      maxInstances,
      timeoutSeconds,
      ...(enforceAppCheck ? { enforceAppCheck: true } : {}),
      ...(secrets ? { secrets } : {}),
    },
    request => handler(request.data, request)
  );
};

module.exports = {
  SANTIAGO_REGION,
  createSantiagoCallable,
  resolveAllowedCorsOrigins,
  resolveEnforceAppCheck,
};
