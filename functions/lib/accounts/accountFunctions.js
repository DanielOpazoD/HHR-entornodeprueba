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
  const callable = (handler, secrets = [], regions, memory = '256MB') =>
    (regions ? functions.region(...regions) : functions)
      .runWith({
        timeoutSeconds: 60,
        maxInstances: 10,
        secrets,
        memory: /** @type {functions.RuntimeOptions['memory']} */ (memory),
      })
      .https.onCall(wrapAccountHandler(handler));
  const santiagoCallable = handler =>
    createSantiagoCallable(wrapAccountHandler(handler), {
      memory: '256MiB',
      concurrency: 1,
      maxInstances: 10,
      timeoutSeconds: 60,
    });
  const signInWithRut = callable(
    credentials.signInWithRut,
    [],
    ['us-central1', 'southamerica-east1'],
    // Password verification is CPU work, and Gen1 CPU scales with memory.
    '1GB'
  );
  return {
    createNursingAccount: callable(admin.createAccount),
    createNursingAccountSantiago: santiagoCallable(admin.createAccount),
    listNursingAccounts: callable(admin.listAccounts),
    listNursingAccountsSantiago: santiagoCallable(admin.listAccounts),
    manageNursingAccount: callable(admin.manageAccount),
    manageNursingAccountSantiago: santiagoCallable(admin.manageAccount),
    enableIndividualAccounts: callable(admin.enableIndividualOnly),
    enableIndividualAccountsSantiago: santiagoCallable(admin.enableIndividualOnly),
    activateNursingAccount: callable(credentials.activateAccount),
    activateNursingAccountSantiago: santiagoCallable(credentials.activateAccount),
    requestNursingPasswordRecovery: callable(recovery.requestRecovery),
    requestNursingPasswordRecoverySantiago: santiagoCallable(recovery.requestRecovery),
    deliverNursingPasswordRecovery: functions
      .runWith({
        timeoutSeconds: 60,
        maxInstances: 10,
        secrets: ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'GMAIL_REFRESH_TOKEN'],
      })
      .firestore.document('hhr_account_recovery/{challengeId}')
      .onCreate((_snapshot, context) => recovery.deliverRecovery(context.params.challengeId)),
    resetNursingPassword: callable(recovery.resetPassword),
    resetNursingPasswordSantiago: santiagoCallable(recovery.resetPassword),
    signInWithRut,
    signInWithRutSantiago: createSantiagoAccountFunction(signInWithRut),
    changeNursingPassword: callable(credentials.changeAccountPassword),
    changeNursingPasswordSantiago: santiagoCallable(credentials.changeAccountPassword),
  };
};

module.exports = { createAccountFunctions };
