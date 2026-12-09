const { createAccountRecovery } = require('./accountRecovery');
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { HttpsError, onCall } = require('firebase-functions/v2/https');
const { createAccountAdministration } = require('./accountAdministration');
const { createAccountCredentials } = require('./accountCredentials');
const { createSantiagoAccountFunction } = require('./accountSantiagoFunction');
const { resolveFirebaseProjectId } = require('../runtime/runtimeConfig');
const {
  SANTIAGO_REGION,
  createSantiagoCallable,
  resolveAllowedCorsOrigins,
  resolveEnforceAppCheck,
} = require('../runtime/santiagoCallable');

/**
 * @typedef {import('./accountAdministration').AccountAdministrationDependencies & {
 *   passwordVerifier?: import('./accountTransport').PasswordVerifierFn;
 *   sendMail?: (params: { email: string; code: string }) => Promise<void>;
 * }} AccountFunctionsDependencies
 */

/**
 * @param {AccountFunctionsDependencies} dependencies
 */
const createAccountFunctions = dependencies => {
  const admin = createAccountAdministration(dependencies);
  const credentials = createAccountCredentials(dependencies);
  const recovery = createAccountRecovery({
    ...dependencies,
    finalizePassword: credentials.finalizePassword,
  });
  /**
   * @template TData
   * @template TResult
   * @param {(data: TData, context: import('./accountPolicy').AccountCallableContext) => Promise<TResult>} handler
   * @returns {(data: TData, context: import('./accountPolicy').AccountCallableContext) => Promise<TResult>}
   */
  const wrapAccountHandler = handler => async (data, context) => {
    try {
      return await handler(data, context);
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      // Credentials, invitation tokens and provider bodies never reach logs or clients.
      throw new HttpsError('internal', 'No se pudo completar la operación de acceso.');
    }
  };
  /**
   * @template TData
   * @template TResult
   * @param {(data: TData, context: import('./accountPolicy').AccountCallableContext) => Promise<TResult>} handler
   */
  const santiagoCallable = handler =>
    createSantiagoCallable(wrapAccountHandler(handler), {
      memory: '256MiB',
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 60,
    });
  // Gen 2 callable protocol adapter wrapped by the existing Gen 2 Santiago HTTP endpoint.
  const wrappedSignInWithRut = wrapAccountHandler(credentials.signInWithRut);
  const signInWithRutHandler = onCall(
    {
      cors: resolveAllowedCorsOrigins(),
      ...(resolveEnforceAppCheck(undefined) ? { enforceAppCheck: true } : {}),
    },
    request => wrappedSignInWithRut(request.data, request)
  );
  return {
    createNursingAccountSantiago: santiagoCallable(admin.createAccount),
    listNursingAccountsSantiago: santiagoCallable(admin.listAccounts),
    manageNursingAccountSantiago: santiagoCallable(admin.manageAccount),
    enableIndividualAccountsSantiago: santiagoCallable(admin.enableIndividualOnly),
    activateNursingAccountSantiago: santiagoCallable(credentials.activateAccount),
    requestNursingPasswordRecoverySantiago: santiagoCallable(recovery.requestRecovery),
    deliverNursingPasswordRecoverySantiago: onDocumentCreated(
      {
        region: SANTIAGO_REGION,
        document: 'hhr_account_recovery/{challengeId}',
        serviceAccount: `${resolveFirebaseProjectId()}@appspot.gserviceaccount.com`,
        timeoutSeconds: 60,
        maxInstances: 10,
        secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'],
      },
      event => recovery.deliverRecovery(event.params.challengeId)
    ),
    resetNursingPasswordSantiago: santiagoCallable(recovery.resetPassword),
    signInWithRutSantiago: createSantiagoAccountFunction(signInWithRutHandler),
    changeNursingPasswordSantiago: santiagoCallable(credentials.changeAccountPassword),
  };
};

module.exports = { createAccountFunctions };
