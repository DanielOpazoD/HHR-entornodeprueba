const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { createAccountCredentials } = require('./accountCredentials');
const { createSantiagoAccountFunction } = require('./accountSantiagoFunction');
const {
  resolveAllowedCorsOrigins,
  resolveEnforceAppCheck,
} = require('../runtime/santiagoCallable');

/**
 * @typedef {{
 *   auth?: import('./accountPolicy').AccountAuth;
 *   firestore?: import('./accountPolicy').AccountFirestore;
 *   getAuth?: () => import('./accountPolicy').AccountAuth;
 *   getFirestore?: () => import('./accountPolicy').AccountFirestore;
 *   now?: () => number;
 *   passwordVerifier?: import('./accountTransport').PasswordVerifierFn;
 * }} SignInWithRutFunctionDependencies
 */

/**
 * Wraps the RUT sign-in handler with the sanitized HttpsError boundary and the
 * Gen 2 Santiago HTTP callable adapter.
 * @param {(data: import('./accountCredentials').SignInWithRutInput | null | undefined, context: import('./accountPolicy').AccountCallableContext) => Promise<unknown>} handler
 */
const createSignInWithRutEndpoint = handler => {
  const signInWithRutHandler = onCall(
    {
      cors: resolveAllowedCorsOrigins(),
      ...(resolveEnforceAppCheck(undefined) ? { enforceAppCheck: true } : {}),
    },
    async request => {
      try {
        return await handler(request.data, request);
      } catch (error) {
        if (error instanceof HttpsError) throw error;
        // Credentials, invitation tokens and provider bodies never reach logs or clients.
        throw new HttpsError('internal', 'No se pudo completar la operación de acceso.');
      }
    }
  );
  return createSantiagoAccountFunction(signInWithRutHandler);
};

/**
 * Isolated cold-start entrypoint for `signInWithRutSantiago`.
 * Resolves Firebase Admin services lazily on first request so Firestore/Auth SDKs,
 * `v2/firestore`, `accountRecovery`, `gmailRestClient` and `accountAdministration`
 * stay out of the login container cold-start graph.
 * @param {SignInWithRutFunctionDependencies} dependencies
 */
const createSignInWithRutFunction = dependencies => {
  /** @type {ReturnType<typeof createAccountCredentials> | null} */
  let cachedCredentials = null;
  const getCredentials = () => {
    if (!cachedCredentials) {
      cachedCredentials = createAccountCredentials({
        auth: /** @type {import('./accountPolicy').AccountAuth} */ (
          dependencies.getAuth ? dependencies.getAuth() : dependencies.auth
        ),
        firestore: /** @type {import('./accountPolicy').AccountFirestore} */ (
          dependencies.getFirestore ? dependencies.getFirestore() : dependencies.firestore
        ),
        now: dependencies.now,
        passwordVerifier: dependencies.passwordVerifier,
      });
    }
    return cachedCredentials;
  };
  return createSignInWithRutEndpoint((data, context) =>
    getCredentials().signInWithRut(data, context)
  );
};

module.exports = { createSignInWithRutEndpoint, createSignInWithRutFunction };
