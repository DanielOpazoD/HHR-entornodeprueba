const { createAccountRecovery } = require('./accountRecovery');
const functions = require('firebase-functions/v1');
const { HttpsError } = require('firebase-functions/v2/https');
const { createAccountAdministration } = require('./accountAdministration');
const { createAccountCredentials } = require('./accountCredentials');
const { createSantiagoAccountFunction } = require('./accountSantiagoFunction');
const { createSantiagoCallable } = require('../runtime/santiagoCallable');

const createAccountFunctions = dependencies => {
  const admin = createAccountAdministration(dependencies);
  const credentials = createAccountCredentials(dependencies);
  const recovery = createAccountRecovery({
    ...dependencies,
    finalizePassword: credentials.finalizePassword,
  });
  const wrapAccountHandler = handler => async (data, context) => {
    try {
      return await handler(data, context);
    } catch (error) {
      if (error instanceof HttpsError) throw error;
      // Credentials, invitation tokens and provider bodies never reach logs or clients.
      throw new HttpsError('internal', 'No se pudo completar la operación de acceso.');
    }
  };
  const santiagoCallable = handler =>
    createSantiagoCallable(wrapAccountHandler(handler), {
      memory: '256MiB',
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 60,
    });
  // Internal v1 callable protocol adapter wrapped by the Gen 2 Santiago HTTP endpoint.
  const signInWithRutHandler = functions.https.onCall(
    wrapAccountHandler(credentials.signInWithRut)
  );
  return {
    createNursingAccountSantiago: santiagoCallable(admin.createAccount),
    listNursingAccountsSantiago: santiagoCallable(admin.listAccounts),
    manageNursingAccountSantiago: santiagoCallable(admin.manageAccount),
    enableIndividualAccountsSantiago: santiagoCallable(admin.enableIndividualOnly),
    activateNursingAccountSantiago: santiagoCallable(credentials.activateAccount),
    requestNursingPasswordRecoverySantiago: santiagoCallable(recovery.requestRecovery),
    deliverNursingPasswordRecovery: functions
      .runWith({
        timeoutSeconds: 60,
        maxInstances: 10,
        secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'],
      })
      .firestore.document('hhr_account_recovery/{challengeId}')
      .onCreate((_snapshot, context) => recovery.deliverRecovery(context.params.challengeId)),
    resetNursingPasswordSantiago: santiagoCallable(recovery.resetPassword),
    signInWithRutSantiago: createSantiagoAccountFunction(signInWithRutHandler),
    changeNursingPasswordSantiago: santiagoCallable(credentials.changeAccountPassword),
  };
};

module.exports = { createAccountFunctions };
