// Domain-grouped Cloud Functions entrypoint with FUNCTION_TARGET-aware lazy loading.
// During Firebase deploy discovery / emulators (FUNCTION_TARGET unset), all domain groups load
// and register identically. In Cloud Run production (FUNCTION_TARGET=<name>), only the owning
// domain group is required so unrelated domains stay out of the cold-start module graph.

const appContext = require('./lib/appContext');
const { HOSPITAL_CAPACITY } = appContext;

/** @type {ReturnType<typeof import('./lib/auth/authHelpersFactory').createAuthHelpers> | null} */
let cachedRoleHelpers = null;
const getRoleHelpers = () => {
  if (!cachedRoleHelpers) {
    const { createAuthHelpers } = require('./lib/auth/authHelpersFactory');
    cachedRoleHelpers = createAuthHelpers({ firestore: appContext.firestore });
  }
  return cachedRoleHelpers;
};

/** @param {string} token */
const verifyIdToken = token => appContext.auth.verifyIdToken(token, true);
/** @param {string} token */
const verifyIdTokenFast = token => appContext.auth.verifyIdToken(token, false);
/** @type {ResolveRoleForEmailFn} */
const resolveRoleForEmail = (email, context, options) =>
  getRoleHelpers().resolveRoleForEmail(email, context, options);
/** Uncached role lookup for login checks, role mutations, and DICOM cache renewals. */
/** @type {ResolveRoleForEmailFn} */
const resolveUncachedRoleForEmail = (email, context) =>
  getRoleHelpers().resolveRoleForEmail(email, context, { bypassRolesCache: true });
/** @param {CallableContextLike | undefined} context */
const hasCallableClinicalAccess = context => getRoleHelpers().hasCallableClinicalAccess(context);

/** @type {Array<{ exports: string[], load: () => Record<string, unknown> }>} */
const FUNCTION_GROUPS = [
  {
    exports: ['checkUserRoleSantiago'],
    load: () => {
      const { createCheckUserRoleFunction } = require('./lib/auth/authFunctionsFactory');
      return {
        checkUserRoleSantiago: createCheckUserRoleFunction({
          resolveRoleForEmail: resolveUncachedRoleForEmail,
        }),
      };
    },
  },
  {
    exports: ['setUserRoleSantiago', 'syncCurrentUserRoleClaimSantiago'],
    load: () => {
      const { createAuthRoleMutationFunctions } = require('./lib/auth/authFunctionsFactory');
      const { createAuthHelpers } = require('./lib/auth/authHelpersFactory');
      return createAuthRoleMutationFunctions({
        auth: appContext.auth,
        helpers: createAuthHelpers({ firestore: appContext.firestore, rolesCacheTtlMs: 0 }),
      });
    },
  },
  {
    exports: ['signInWithRutSantiago'],
    load: () => {
      const { createSignInWithRutFunction } = require('./lib/accounts/signInWithRutFunction');
      return {
        signInWithRutSantiago: createSignInWithRutFunction({
          getAuth: () => appContext.auth,
          // Avoid gRPC startup for this isolated login. Discovery and emulators share the default client.
          getFirestore: () =>
            activeTarget === 'signInWithRutSantiago' && !process.env.FIRESTORE_EMULATOR_HOST
              ? require('firebase-admin/firestore').initializeFirestore(appContext.app, {
                  preferRest: true,
                })
              : appContext.firestore,
        }),
      };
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
      'changeNursingPasswordSantiago',
    ],
    load: () => {
      const { createAccountFunctions } = require('./lib/accounts/accountFunctions');
      const { signInWithRutSantiago: _isolatedSignIn, ...accountManagementFunctions } =
        createAccountFunctions({
          auth: appContext.auth,
          firestore: appContext.firestore,
          helpers: getRoleHelpers(),
        });
      return accountManagementFunctions;
    },
  },
  {
    exports: ['clinicalChecklistsSantiago'],
    load: () => {
      const { createClinicalChecklistFunctions } = require('./lib/checklists/checklistFunctions');
      return createClinicalChecklistFunctions({
        firestore: appContext.firestore,
        resolveRoleForEmail,
      });
    },
  },
  {
    exports: ['nursingHandoffExtension'],
    load: () => {
      const {
        createNursingHandoffDemoFunctions,
      } = require('./lib/handoff/nursingHandoffExtension');
      return createNursingHandoffDemoFunctions({
        firestore: appContext.firestore,
        Timestamp: appContext.Timestamp,
        FieldValue: appContext.FieldValue,
      });
    },
  },
  {
    exports: ['registerNursingHandoffDeviceSantiago', 'nursingHandoffDeviceSantiago'],
    load: () => {
      const { createNursingHandoffDeviceFunctions } = require('./lib/handoff/nursingHandoffDevice');
      return createNursingHandoffDeviceFunctions({
        firestore: appContext.firestore,
        auth: appContext.auth,
        Timestamp: appContext.Timestamp,
        FieldValue: appContext.FieldValue,
      });
    },
  },
  {
    exports: ['nursingHandoffHostedSantiago'],
    load: () => {
      const { createHostedNursingHandoff } = require('./lib/handoff/nursingHandoffHosted');
      return {
        nursingHandoffHostedSantiago: createHostedNursingHandoff({
          firestore: appContext.firestore,
          auth: appContext.auth,
          Timestamp: appContext.Timestamp,
          FieldValue: appContext.FieldValue,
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
        firestore: appContext.firestore,
        Timestamp: appContext.Timestamp,
        FieldValue: appContext.FieldValue,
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
      return createDailyRecordRestoreFunctions({
        firestore: appContext.firestore,
        Timestamp: appContext.Timestamp,
        resolveRoleForEmail,
      });
    },
  },
  {
    exports: ['pruneDailyRecordHistoryV2'],
    load: () => {
      const {
        createDailyRecordHistoryFunctions,
      } = require('./lib/daily-record/pruneDailyRecordHistory');
      return createDailyRecordHistoryFunctions({ firestore: appContext.firestore });
    },
  },
  {
    exports: ['calculateMinsalStatsSantiago', 'setMinsalSpecialtyReclassificationSantiago'],
    load: () => {
      const { createMinsalFunctions } = require('./lib/minsal/minsalFunctions');
      return createMinsalFunctions({
        firestore: appContext.firestore,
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
      return createAdminCudyrResultFunctions({
        firestore: appContext.firestore,
        Timestamp: appContext.Timestamp,
        resolveRoleForEmail,
      });
    },
  },
  {
    exports: ['archiveCudyrHistorySantiago', 'readCudyrHistorySantiago'],
    load: () => {
      const { createCudyrHistoryFunctions } = require('./lib/cudyr/cudyrHistoryFunctions');
      return createCudyrHistoryFunctions({
        firestore: appContext.firestore,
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
        firestore: appContext.firestore,
        Timestamp: appContext.Timestamp,
        FieldValue: appContext.FieldValue,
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
      return createSpecialtyPolicyFunctions({
        firestore: appContext.firestore,
        resolveRoleForEmail,
      });
    },
  },
  {
    exports: ['requestSpecialtyJevSuggestionSantiago'],
    load: () => {
      const { createSpecialtyJevFunctions } = require('./lib/specialty/specialtyJevFunctions');
      return createSpecialtyJevFunctions({
        firestore: appContext.firestore,
        resolveRoleForEmail,
      });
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
      'listPrescriptionUploadPatientOptionsSantiago',
      'submitScannedDocumentSantiago',
      'listScannedDocumentsSantiago',
      'confirmScannedDocumentUploadedSantiago',
    ],
    load: () => {
      const {
        createDocumentScannerPickerFunctions,
        validatePinAgainstConfig,
        resolveUploadPatientOptionForExactDate,
      } = require('./lib/prescriptions/prescriptionAccessFunctions');
      const {
        createDocumentScannerFunctions,
      } = require('./lib/document-scanner/documentScannerFunctions');
      return {
        ...createDocumentScannerPickerFunctions({
          firestore: appContext.firestore,
          resolveRoleForEmail,
        }),
        ...createDocumentScannerFunctions({
          firestore: appContext.firestore,
          storage: appContext.storage,
          resolveRoleForEmail,
          validatePin: validatePinAgainstConfig,
          resolvePatientOption: resolveUploadPatientOptionForExactDate,
        }),
      };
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
          verifyIdTokenFast,
          resolveRoleForEmail: resolveUncachedRoleForEmail,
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
          firestore: appContext.firestore,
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
          getFirestore: () => appContext.firestore,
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
          getFirestore: () => appContext.firestore,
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
  {
    exports: ['loginAppearanceSantiago'],
    load: () => {
      const { createLoginAppearanceFunction } = require('./lib/loginAppearance/publicAppearance');
      return { loginAppearanceSantiago: createLoginAppearanceFunction(() => appContext.firestore) };
    },
  },
  {
    exports: ['eloisaExtensionPolicySantiago'],
    load: () => {
      const {
        createEloisaExtensionPolicyFunction,
      } = require('./lib/extension/eloisaExtensionPolicyFunction');
      return {
        eloisaExtensionPolicySantiago: createEloisaExtensionPolicyFunction({
          getFirestore: () =>
            activeTarget === 'eloisaExtensionPolicySantiago' && !process.env.FIRESTORE_EMULATOR_HOST
              ? require('firebase-admin/firestore').initializeFirestore(appContext.app, {
                  preferRest: true,
                })
              : appContext.firestore,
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
