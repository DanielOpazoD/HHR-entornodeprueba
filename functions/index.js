// Domain-grouped Cloud Functions entrypoint with FUNCTION_TARGET-aware lazy loading.
// During Firebase deploy discovery / emulators (FUNCTION_TARGET unset), all domain groups load
// and register identically. In Cloud Run production (FUNCTION_TARGET=<name>), only the owning
// domain group is required so unrelated domains stay out of the cold-start module graph.

const {
  auth,
  firestore,
  storage,
  FieldValue,
  Timestamp,
  HOSPITAL_CAPACITY,
} = require('./lib/appContext');

let cachedAuthHelpers = null;
const getAuthHelpers = () => {
  if (!cachedAuthHelpers) {
    const { createAuthHelpers } = require('./lib/auth/authHelpersFactory');
    cachedAuthHelpers = createAuthHelpers({ auth, firestore });
  }
  return cachedAuthHelpers;
};

const verifyIdToken = token => auth.verifyIdToken(token);
const resolveRoleForEmail = (email, context) =>
  getAuthHelpers().resolveRoleForEmail(email, context);
const hasCallableClinicalAccess = context => getAuthHelpers().hasCallableClinicalAccess(context);

/** @type {Array<{ exports: string[], load: () => Record<string, unknown> }>} */
const FUNCTION_GROUPS = [
  {
    exports: [
      'onUserCreated',
      'setUserRoleSantiago',
      'syncCurrentUserRoleClaimSantiago',
      'checkUserRoleSantiago',
    ],
    load: () => {
      const { createAuthFunctions } = require('./lib/auth/authFunctionsFactory');
      return createAuthFunctions({ auth, helpers: getAuthHelpers() });
    },
  },
  {
    exports: [
      'createNursingAccountSantiago',
      'listNursingAccountsSantiago',
      'manageNursingAccountSantiago',
      'enableIndividualAccountsSantiago',
      'activateNursingAccountSantiago',
      'requestNursingPasswordRecoverySantiago',
      'deliverNursingPasswordRecoverySantiago',
      'resetNursingPasswordSantiago',
      'signInWithRutSantiago',
      'changeNursingPasswordSantiago',
    ],
    load: () => {
      const { createAccountFunctions } = require('./lib/accounts/accountFunctions');
      return createAccountFunctions({ auth, firestore, helpers: getAuthHelpers() });
    },
  },
  {
    exports: ['clinicalChecklistsSantiago'],
    load: () => {
      const { createClinicalChecklistFunctions } = require('./lib/checklists/checklistFunctions');
      return createClinicalChecklistFunctions({ firestore, resolveRoleForEmail });
    },
  },
  {
    exports: ['nursingHandoffExtension'],
    load: () => {
      const {
        createNursingHandoffDemoFunctions,
      } = require('./lib/handoff/nursingHandoffExtension');
      return createNursingHandoffDemoFunctions({ firestore, Timestamp, FieldValue });
    },
  },
  {
    exports: ['registerNursingHandoffDeviceSantiago', 'nursingHandoffDeviceSantiago'],
    load: () => {
      const { createNursingHandoffDeviceFunctions } = require('./lib/handoff/nursingHandoffDevice');
      return createNursingHandoffDeviceFunctions({ firestore, auth, Timestamp, FieldValue });
    },
  },
  {
    exports: ['nursingHandoffHostedSantiago'],
    load: () => {
      const { createHostedNursingHandoff } = require('./lib/handoff/nursingHandoffHosted');
      return {
        nursingHandoffHostedSantiago: createHostedNursingHandoff({
          firestore,
          auth,
          Timestamp,
          FieldValue,
          resolveRoleForEmail,
        }),
      };
    },
  },
  {
    exports: ['openMedicalHandoffSpreadsheetSantiago'],
    load: () => {
      const {
        createMedicalHandoffSpreadsheetFunctions,
      } = require('./lib/handoff/medicalHandoffSpreadsheetFunctions');
      return createMedicalHandoffSpreadsheetFunctions({ resolveRoleForEmail });
    },
  },
  {
    exports: [
      'saveDailyRecordWithClinicalAuthoritySantiago',
      'patchDailyRecordWithClinicalAuthoritySantiago',
    ],
    load: () => {
      const {
        createDailyRecordWriteAuthorityFunctions,
      } = require('./lib/daily-record/dailyRecordWriteAuthorityFunctions');
      return createDailyRecordWriteAuthorityFunctions({
        firestore,
        Timestamp,
        FieldValue,
        resolveRoleForEmail,
      });
    },
  },
  {
    exports: ['previewDailyRecordRestoreSantiago', 'restoreDailyRecordSantiago'],
    load: () => {
      const {
        createDailyRecordRestoreFunctions,
      } = require('./lib/daily-record/dailyRecordRestoreFunctions');
      return createDailyRecordRestoreFunctions({ firestore, Timestamp, resolveRoleForEmail });
    },
  },
  {
    exports: ['pruneDailyRecordHistoryV2'],
    load: () => {
      const {
        createDailyRecordHistoryFunctions,
      } = require('./lib/daily-record/pruneDailyRecordHistory');
      return createDailyRecordHistoryFunctions({ firestore });
    },
  },
  {
    exports: ['calculateMinsalStatsSantiago', 'setMinsalSpecialtyReclassificationSantiago'],
    load: () => {
      const { createMinsalFunctions } = require('./lib/minsal/minsalFunctions');
      return createMinsalFunctions({
        firestore,
        hospitalCapacity: HOSPITAL_CAPACITY,
        hasCallableClinicalAccess,
        resolveRoleForEmail,
      });
    },
  },
  {
    exports: ['setAdminCudyrResultSantiago'],
    load: () => {
      const { createAdminCudyrResultFunctions } = require('./lib/cudyr/adminCudyrResultFunctions');
      return createAdminCudyrResultFunctions({ firestore, Timestamp, resolveRoleForEmail });
    },
  },
  {
    exports: ['archiveCudyrHistorySantiago', 'readCudyrHistorySantiago'],
    load: () => {
      const { createCudyrHistoryFunctions } = require('./lib/cudyr/cudyrHistoryFunctions');
      return createCudyrHistoryFunctions({
        firestore,
        resolveRoleForEmail,
        hasCallableClinicalAccess,
      });
    },
  },
  {
    exports: ['applyRayenClinicalEnrichmentBatchSantiago'],
    load: () => {
      const {
        createRayenClinicalEnrichmentFunctions,
      } = require('./lib/rayen/rayenClinicalEnrichmentFunctions');
      return createRayenClinicalEnrichmentFunctions({
        firestore,
        Timestamp,
        FieldValue,
        resolveRoleForEmail,
      });
    },
  },
  {
    exports: ['publishSpecialtyMemorySantiago', 'configureSpecialtyPolicySantiago'],
    load: () => {
      const {
        createSpecialtyPolicyFunctions,
      } = require('./lib/specialty/specialtyPolicyFunctions');
      return createSpecialtyPolicyFunctions({ firestore, resolveRoleForEmail });
    },
  },
  {
    exports: ['requestSpecialtyJevSuggestionSantiago'],
    load: () => {
      const { createSpecialtyJevFunctions } = require('./lib/specialty/specialtyJevFunctions');
      return createSpecialtyJevFunctions({ firestore, resolveRoleForEmail });
    },
  },
  {
    exports: ['renderClinicalDocumentPdfFromHtmlSantiago'],
    load: () => {
      const {
        createClinicalDocumentPdfRenderFunctions,
      } = require('./lib/clinical-documents/clinicalDocumentPdfRenderFunctions');
      return createClinicalDocumentPdfRenderFunctions({ resolveRoleForEmail });
    },
  },
  {
    exports: [
      'validatePrescriptionAccessPinSantiago',
      'listPrescriptionUploadPatientOptionsSantiago',
      'listPrescriptionUploadReadonlyRecordsSantiago',
      'submitPrescriptionPhotoSantiago',
      'setPrescriptionAccessPinSantiago',
    ],
    load: () => {
      const {
        createPrescriptionAccessFunctions,
      } = require('./lib/prescriptions/prescriptionAccessFunctions');
      return createPrescriptionAccessFunctions({ firestore, storage, resolveRoleForEmail });
    },
  },
  {
    exports: ['prescriptionImageProxySantiago'],
    load: () => {
      const {
        createPrescriptionImageProxySantiagoFunction,
      } = require('./lib/prescriptions/prescriptionImageProxySantiagoFunction');
      return {
        prescriptionImageProxySantiago: createPrescriptionImageProxySantiagoFunction(),
      };
    },
  },
  {
    exports: [
      'submitScannedDocumentSantiago',
      'listScannedDocumentsSantiago',
      'confirmScannedDocumentUploadedSantiago',
    ],
    load: () => {
      const {
        validatePinAgainstConfig,
        resolveUploadPatientOptionForExactDate,
      } = require('./lib/prescriptions/prescriptionAccessFunctions');
      const {
        createDocumentScannerFunctions,
      } = require('./lib/document-scanner/documentScannerFunctions');
      return createDocumentScannerFunctions({
        firestore,
        storage,
        resolveRoleForEmail,
        validatePin: validatePinAgainstConfig,
        resolvePatientOption: resolveUploadPatientOptionForExactDate,
      });
    },
  },
  {
    exports: ['mmradDicomSantiago'],
    load: () => {
      const {
        createMmradDicomSantiagoFunction,
      } = require('./lib/mmrad/mmradDicomSantiagoFunction');
      return {
        mmradDicomSantiago: createMmradDicomSantiagoFunction({
          verifyIdToken,
          resolveRoleForEmail,
        }),
      };
    },
  },
  {
    exports: ['mmradSearchSantiago'],
    load: () => {
      const {
        createMmradSearchSantiagoFunction,
      } = require('./lib/mmrad/mmradSearchSantiagoFunction');
      return {
        mmradSearchSantiago: createMmradSearchSantiagoFunction({
          verifyIdToken,
          resolveRoleForEmail,
        }),
      };
    },
  },
  {
    exports: ['clinicalAiSantiago'],
    load: () => {
      const { createClinicalAiSantiagoFunction } = require('./lib/ai/clinicalAiSantiagoFunction');
      return {
        clinicalAiSantiago: createClinicalAiSantiagoFunction({
          firestore,
          verifyIdToken,
          resolveRoleForEmail,
        }),
      };
    },
  },
  {
    exports: ['sendFugaNotificationSantiago'],
    load: () => {
      const {
        createSendFugaNotificationSantiagoFunction,
      } = require('./lib/fuga/sendFugaNotificationSantiagoFunction');
      return {
        sendFugaNotificationSantiago: createSendFugaNotificationSantiagoFunction({
          verifyIdToken,
          resolveRoleForEmail,
        }),
      };
    },
  },
  {
    exports: ['sendCensusEmailSantiago'],
    load: () => {
      const {
        createSendCensusEmailSantiagoFunction,
      } = require('./lib/census/sendCensusEmailSantiagoFunction');
      return {
        sendCensusEmailSantiago: createSendCensusEmailSantiagoFunction({
          verifyIdToken,
          resolveRoleForEmail,
        }),
      };
    },
  },
  {
    exports: ['syslabProxySantiago'],
    load: () => {
      const {
        createSyslabProxySantiagoFunction,
      } = require('./lib/laboratory/syslabProxySantiagoFunction');
      return {
        syslabProxySantiago: createSyslabProxySantiagoFunction({
          verifyIdToken,
          resolveRoleForEmail,
        }),
      };
    },
  },
  {
    exports: ['exalabProxySantiago'],
    load: () => {
      const {
        createExalabProxySantiagoFunction,
      } = require('./lib/laboratory/exalabProxySantiagoFunction');
      return {
        exalabProxySantiago: createExalabProxySantiagoFunction({
          verifyIdToken,
          resolveRoleForEmail,
        }),
      };
    },
  },
];

const activeTarget = process.env.FUNCTION_TARGET?.trim() || '';
const matchingGroup = activeTarget
  ? FUNCTION_GROUPS.find(group => group.exports.includes(activeTarget))
  : undefined;

const selectedGroups = matchingGroup ? [matchingGroup] : FUNCTION_GROUPS;

/** @type {Record<string, unknown>} */
const exportedFunctions = {};
for (const group of selectedGroups) {
  Object.assign(exportedFunctions, group.load());
}

module.exports = exportedFunctions;
