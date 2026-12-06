const {
  auth,
  firestore,
  storage,
  FieldValue,
  Timestamp,
  HOSPITAL_CAPACITY,
} = require('./lib/appContext');
const { createAuthHelpers, createAuthFunctions } = require('./lib/authFunctions');
const { createMinsalFunctions } = require('./lib/minsalFunctions');
const {
  createDailyRecordWriteAuthorityFunctions,
} = require('./lib/dailyRecordWriteAuthorityFunctions');
const { createAdminCudyrResultFunctions } = require('./lib/adminCudyrResultFunctions');
const { createCudyrHistoryFunctions } = require('./lib/cudyrHistoryFunctions');
const {
  createRayenClinicalEnrichmentFunctions,
} = require('./lib/rayenClinicalEnrichmentFunctions');
const { createSpecialtyPolicyFunctions } = require('./lib/specialtyPolicyFunctions');
const { createSpecialtyJevFunctions } = require('./lib/specialtyJevFunctions');
const {
  createClinicalDocumentPdfRenderFunctions,
} = require('./lib/clinicalDocumentPdfRenderFunctions');
const { createPrescriptionAccessFunctions } = require('./lib/prescriptionAccessFunctions');
const {
  validatePinAgainstConfig,
  resolveUploadPatientOptionForExactDate,
} = require('./lib/prescriptionAccessFunctions');
const { createDocumentScannerFunctions } = require('./lib/documentScannerFunctions');
const {
  createMedicalHandoffSpreadsheetFunctions,
} = require('./lib/medicalHandoffSpreadsheetFunctions');

const { createDailyRecordHistoryFunctions } = require('./lib/pruneDailyRecordHistory');

const { createAccountFunctions } = require('./lib/accounts/accountFunctions');

const { createDailyRecordRestoreFunctions } = require('./lib/dailyRecordRestoreFunctions');

const { createMmradDicomSantiagoFunction } = require('./lib/mmrad/mmradDicomSantiagoFunction');
const { createMmradSearchSantiagoFunction } = require('./lib/mmrad/mmradSearchSantiagoFunction');
const { createClinicalAiSantiagoFunction } = require('./lib/ai/clinicalAiSantiagoFunction');
const {
  createSyslabProxySantiagoFunction,
} = require('./lib/laboratory/syslabProxySantiagoFunction');
const {
  createExalabProxySantiagoFunction,
} = require('./lib/laboratory/exalabProxySantiagoFunction');
const {
  createSendFugaNotificationSantiagoFunction,
} = require('./lib/fuga/sendFugaNotificationSantiagoFunction');
const {
  createSendCensusEmailSantiagoFunction,
} = require('./lib/census/sendCensusEmailSantiagoFunction');
const {
  createPrescriptionImageProxySantiagoFunction,
} = require('./lib/prescriptions/prescriptionImageProxySantiagoFunction');

const { createNursingHandoffDemoFunctions } = require('./lib/nursingHandoffExtension');
const { createHostedNursingHandoff } = require('./lib/nursingHandoffHosted');
const { createNursingHandoffDeviceFunctions } = require('./lib/nursingHandoffDevice');

const { createClinicalChecklistFunctions } = require('./lib/checklists/checklistFunctions');
const authHelpers = createAuthHelpers({ auth, firestore });

module.exports = {
  ...createClinicalChecklistFunctions({
    firestore,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createNursingHandoffDemoFunctions({ firestore, Timestamp, FieldValue }),
  ...createNursingHandoffDeviceFunctions({ firestore, auth, Timestamp, FieldValue }),
  nursingHandoffHostedSantiago: createHostedNursingHandoff({
    firestore,
    auth,
    Timestamp,
    FieldValue,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createDailyRecordRestoreFunctions({
    firestore,
    Timestamp,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createDailyRecordHistoryFunctions({ firestore }),
  ...createAccountFunctions({ auth, firestore, helpers: authHelpers }),
  ...createMinsalFunctions({
    firestore,
    hospitalCapacity: HOSPITAL_CAPACITY,
    hasCallableClinicalAccess: authHelpers.hasCallableClinicalAccess,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createAuthFunctions({
    auth,
    helpers: authHelpers,
  }),
  ...createDailyRecordWriteAuthorityFunctions({
    firestore,
    Timestamp,
    FieldValue,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createAdminCudyrResultFunctions({
    firestore,
    Timestamp,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createCudyrHistoryFunctions({
    firestore,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
    hasCallableClinicalAccess: authHelpers.hasCallableClinicalAccess,
  }),
  ...createRayenClinicalEnrichmentFunctions({
    firestore,
    Timestamp,
    FieldValue,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createSpecialtyPolicyFunctions({
    firestore,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createSpecialtyJevFunctions({
    firestore,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createClinicalDocumentPdfRenderFunctions({
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createPrescriptionAccessFunctions({
    firestore,
    storage,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  ...createDocumentScannerFunctions({
    firestore,
    storage,
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
    validatePin: validatePinAgainstConfig,
    resolvePatientOption: resolveUploadPatientOptionForExactDate,
  }),
  ...createMedicalHandoffSpreadsheetFunctions({
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  mmradDicomSantiago: createMmradDicomSantiagoFunction({
    verifyIdToken: token => auth.verifyIdToken(token),
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  mmradSearchSantiago: createMmradSearchSantiagoFunction({
    verifyIdToken: token => auth.verifyIdToken(token),
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  clinicalAiSantiago: createClinicalAiSantiagoFunction({
    firestore,
    verifyIdToken: token => auth.verifyIdToken(token),
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  sendFugaNotificationSantiago: createSendFugaNotificationSantiagoFunction({
    verifyIdToken: token => auth.verifyIdToken(token),
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  sendCensusEmailSantiago: createSendCensusEmailSantiagoFunction({
    verifyIdToken: token => auth.verifyIdToken(token),
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  prescriptionImageProxySantiago: createPrescriptionImageProxySantiagoFunction(),
  syslabProxySantiago: createSyslabProxySantiagoFunction({
    verifyIdToken: token => auth.verifyIdToken(token),
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
  exalabProxySantiago: createExalabProxySantiagoFunction({
    verifyIdToken: token => auth.verifyIdToken(token),
    resolveRoleForEmail: authHelpers.resolveRoleForEmail,
  }),
};
