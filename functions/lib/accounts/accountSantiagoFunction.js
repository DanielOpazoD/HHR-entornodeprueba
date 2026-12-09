const { onRequest } = require('firebase-functions/v2/https');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');

/**
 * @typedef {((
 *   request: import('firebase-functions/v2/https').Request,
 *   response: import('firebase-functions/v2/https').Response
 * ) => void | Promise<void>) & {
 *   __endpoint?: { platform?: string };
 *   run?: (...args: any[]) => unknown;
 * }} AccountCallableHandler
 */

// The existing callable owns its protocol, CORS, authentication and error policy.
/**
 * @param {AccountCallableHandler} callableHandler
 * @returns {import('firebase-functions/v2/https').HttpsFunction & {
 *   run?: (request?: ({ data?: unknown } & JsonRecord)) => unknown;
 * }}
 */
const createSantiagoAccountFunction = callableHandler => {
  const fn = onRequest(
    {
      region: 'southamerica-west1',
      serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
      // 1 GiB and 1 CPU were tried (#1158) and did not help: on 2026-11-02 the cold start took
      // 2.46 s (2.0-2.3 s before) and the first answer 1.28 s (1.05-1.15 s before).
      memory: '256MiB',
      cpu: 'gcf_gen1',
      concurrency: 1,
      minInstances: 0,
      maxInstances: 10,
      timeoutSeconds: 60,
    },
    callableHandler
  );
  if (typeof callableHandler?.run === 'function') {
    Object.defineProperty(fn, 'run', {
      /**
       * @param {({ data?: unknown } & JsonRecord) | undefined} request
       */
      value: request =>
        callableHandler.__endpoint?.platform === 'gcfv2'
          ? callableHandler.run?.(request)
          : callableHandler.run?.(request?.data, request),
      enumerable: false,
    });
  }
  return fn;
};

module.exports = { createSantiagoAccountFunction };
