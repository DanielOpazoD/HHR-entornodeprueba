/**
 * QR PIN Patient-Picker Cloud Function support.
 *
 * The standalone Recetas photo-upload module was retired, while the hidden
 * mobile document-scanner (`document-scanner`) still reuses the QR PIN and
 * census patient-picker endpoint (`listPrescriptionUploadPatientOptionsSantiago`).
 */

const { createSantiagoCallable } = require('../runtime/santiagoCallable');
const {
  assertReadonlyUploadDateAllowed,
  readPickerTokenSecret,
  resolveIsoDate,
  resolveUploadPatientOptionForExactDate,
  resolveUploadPatientOptionsForDate,
  sanitizePickerOptionsForTransport,
} = require('./prescriptionUploadReadSupport');
const {
  generatePinSalt,
  hashPin,
  hashPinLegacySha256,
  resolveUploadPickerAccess,
  validatePinAgainstConfig,
} = require('./prescriptionPinAuth');

/**
 * @typedef {import('./prescriptionUploadReadSupport').PrescriptionFirestore} PrescriptionFirestore
 * @typedef {{ firestore: PrescriptionFirestore; resolveRoleForEmail: ResolveRoleForEmailFn }} PickerAuthDeps
 */

/** @param {PickerAuthDeps} deps */
const createListUploadPatientOptionsHandler =
  ({ firestore, resolveRoleForEmail }) =>
  /** @param {JsonRecord | null | undefined} data @param {CallableContextLike} [context] */
  async (data, context) => {
    const payload = data || {};
    const access = await resolveUploadPickerAccess({
      firestore,
      context,
      payload,
      resolveRoleForEmail,
    });

    const date = resolveIsoDate(payload.date);
    assertReadonlyUploadDateAllowed(date);
    const optionsResult = await resolveUploadPatientOptionsForDate(firestore, date);
    const tokenSecret =
      access.pinSalt ||
      (await readPickerTokenSecret(firestore, {
        requireConfiguredSecret: !access.isAuthenticatedStaff,
      }));
    return {
      date,
      ...sanitizePickerOptionsForTransport(optionsResult, {
        includeRut: access.isAuthenticatedStaff,
        tokenSecret,
      }),
    };
  };

/** @param {PickerAuthDeps} deps */
const createDocumentScannerPickerFunctions = ({ firestore, resolveRoleForEmail }) => {
  const listPatientOptionsHandler = createListUploadPatientOptionsHandler({
    firestore,
    resolveRoleForEmail,
  });

  return {
    listPrescriptionUploadPatientOptionsSantiago: createSantiagoCallable(
      listPatientOptionsHandler,
      {
        memory: '256MiB',
        concurrency: 1,
        maxInstances: 10,
        timeoutSeconds: 60,
      }
    ),
  };
};

module.exports = {
  createDocumentScannerPickerFunctions,
  // Direct handler factory for unit tests (avoids functions.https.onCall wrapping).
  createListUploadPatientOptionsHandler,
  // Pure helpers exposed for unit testing.
  hashPin,
  hashPinLegacySha256,
  generatePinSalt,
  // Shared server-side access guard and exact-date patient resolver for QR scanner flows.
  validatePinAgainstConfig,
  resolveUploadPatientOptionForExactDate,
};
