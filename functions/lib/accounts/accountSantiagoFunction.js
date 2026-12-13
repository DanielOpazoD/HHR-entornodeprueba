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
      // 512 MiB + 1 CPU + concurrency 10 matches checkUserRoleSantiago so concurrent
      // shift-change logins share warm containers instead of queuing serial cold starts,
      // while signInWithRutSantiago stays isolated in its own minimal FUNCTION_TARGET group.
      memory: '512MiB',
      cpu: 1,
      concurrency: 10,
      minInstances: 0,
      maxInstances: 10,
      timeoutSeconds: 60,
    },
    (request, response) => {
      // Only the browser's CORS preflight is reusable. Every login still reaches the callable.
      if (request.method === 'OPTIONS') response.setHeader('Access-Control-Max-Age', '600');
      return callableHandler(request, response);
    }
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
