// What an authority write reports: the callable response and its telemetry row.
const { HttpsError } = require('firebase-functions/v2/https');
const { HOSPITAL_ID } = require('../runtime/runtimeConfig');
const { sanitizeLogValue } = require('../logging/redaction');
const { SpecialtyDecisionError } = require('../specialty/specialtyDecisionContract');
const { normalizeShortString } = require('./dailyRecordWriteRequest');
const { collectChangedPaths } = require('./dailyRecordWriteRecordState');

/**
 * @typedef {{
 *   type: string,
 *   path: string,
 *   bedId?: string,
 *   episodeKey: string,
 *   message: string,
 * }} ClinicalAuthorityViolation
 *
 * @typedef {{
 *   status: string,
 *   violations: ClinicalAuthorityViolation[],
 * }} ClinicalAuthorityResult
 *
 * @typedef {{
 *   activePatients: number,
 *   canonicalEpisodeIds: number,
 *   fallbackEpisodeKeys: number,
 *   degenerateFallbackEpisodeKeys: number,
 * }} ClinicalEpisodeCoverage
 *
 * @typedef {{
 *   baseRevision: number,
 *   baseLastUpdated: string,
 *   values: JsonRecord,
 * }} AuthorityRecordDelta
 *
 * @typedef {{
 *   lastUpdated: string,
 *   meta: JsonRecord,
 *   record?: unknown,
 *   delta?: AuthorityRecordDelta,
 *   acceptedAsSent?: boolean,
 * }} AuthorityRecordState
 *
 * @typedef {{
 *   success: boolean,
 *   date: string,
 *   mode: string,
 *   authorityStatus: string,
 *   coverage: ClinicalEpisodeCoverage,
 *   violations: Array<{ type: string, path: string, bedId?: string }>,
 *   revision?: number,
 *   mutationId?: string,
 *   recordState?: AuthorityRecordState,
 * }} AuthorityResponse
 *
 * @typedef {{
 *   authMs: number,
 *   txnMs: number,
 *   txnAttempts: number,
 *   historyMs: number,
 * }} AuthorityTimings
 */

/**
 * @param {unknown} error
 * @returns {unknown}
 */
const asSpecialtyHttpsError = error => {
  if (error instanceof SpecialtyDecisionError) {
    return new HttpsError(
      /** @type {import('firebase-functions/v2/https').FunctionsErrorCode} */ (error.code),
      error.message,
      error.details
    );
  }
  return error;
};

/**
 * @param {{
 *   date: string,
 *   mode: string,
 *   authority: ClinicalAuthorityResult,
 *   coverage: ClinicalEpisodeCoverage,
 *   revision?: number,
 *   mutationId?: string,
 *   recordState?: AuthorityRecordState,
 * }} params
 * @returns {AuthorityResponse}
 */
const buildAuthorityResponse = ({
  date,
  mode,
  authority,
  coverage,
  revision,
  mutationId,
  recordState,
}) => {
  /** @type {AuthorityResponse} */
  const response = {
    success: authority.status === 'ok' || authority.status === 'idempotent',
    date,
    mode,
    authorityStatus: authority.status,
    coverage,
    violations: authority.violations.map(violation => ({
      type: violation.type,
      path: violation.path,
      bedId: violation.bedId,
    })),
  };

  if (typeof revision === 'number' && Number.isFinite(revision)) {
    response.revision = revision;
  }
  if (mutationId) {
    response.mutationId = mutationId;
  }
  if (recordState) {
    response.recordState = recordState;
  }

  return response;
};

/** @type {ClinicalEpisodeCoverage} */
const emptyCoverage = {
  activePatients: 0,
  canonicalEpisodeIds: 0,
  fallbackEpisodeKeys: 0,
  degenerateFallbackEpisodeKeys: 0,
};

/** @type {ClinicalAuthorityResult} */
const emptyAuthority = {
  status: 'blocked',
  violations: [],
};

/** @type {ClinicalAuthorityResult} */
const idempotentAuthority = {
  status: 'idempotent',
  violations: [],
};

/**
 * @param {unknown} errorMessage
 * @returns {string | null}
 */
const sanitizeTelemetryErrorMessage = errorMessage => {
  if (typeof errorMessage !== 'string') return null;
  const trimmed = errorMessage.trim();
  if (!trimmed) return null;
  // Strip parenthesized patient names (including multi-bed lists and nested "(cuna RN)" cribs)
  // so operational telemetry in Firestore never stores patient names.
  const sanitized = trimmed.includes('La cama ')
    ? trimmed.replace(/\s*\((?!cuna RN\))[^)]+\)/g, '')
    : trimmed;
  return sanitized.replace(/\s{2,}/g, ' ').slice(0, 240);
};

const FUNCTIONS_TELEMETRY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * @param {{
 *   firestore: FirestoreLike,
 *   date: string,
 *   mode: string,
 *   origin: string,
 *   dryRun: boolean,
 *   authority?: ClinicalAuthorityResult,
 *   coverage?: ClinicalEpisodeCoverage,
 *   syncContract?: SyncContractInput,
 *   status: 'success' | 'failure',
 *   operation?: string,
 *   errorCode?: string | null,
 *   errorMessage?: string | null,
 *   startedAt: number,
 *   timings?: AuthorityTimings | null,
 *   clinicalDerived?: JsonRecord | null,
 * }} params
 * @returns {Promise<void>}
 */
const recordAuthorityTelemetry = async ({
  firestore,
  date,
  mode,
  origin,
  dryRun,
  authority,
  coverage,
  syncContract,
  status,
  operation = 'saveDailyRecordWithClinicalAuthority',
  errorCode,
  errorMessage,
  startedAt,
  timings,
  clinicalDerived,
}) => {
  try {
    const changedPaths = collectChangedPaths(syncContract);
    const safeAuthority = authority || emptyAuthority;
    const safeCoverage = coverage || emptyCoverage;
    const nowMs = Date.now();
    await firestore
      .collection('hospitals')
      .doc(HOSPITAL_ID)
      .collection('functionsTelemetry')
      .add({
        service: 'dailyRecordWriteAuthority',
        operation,
        hospitalId: HOSPITAL_ID,
        durationMs: nowMs - startedAt,
        // Fases del handler: separa autenticación, transacción (con reintentos)
        // e historial post-commit para poder atacar la tajada dominante.
        timings: timings || null,
        attempt: 1,
        totalAttempts: 1,
        status,
        // Firestore rechaza undefined: en éxito estos campos no existen y el
        // .add() fallaba silenciosamente — por eso nunca hubo telemetría de éxito.
        errorCode: errorCode ?? null,
        errorMessage: sanitizeTelemetryErrorMessage(errorMessage),
        timestamp: new Date(nowMs).toISOString(),
        expireAt: new Date(nowMs + FUNCTIONS_TELEMETRY_TTL_MS),
        context: {
          date,
          mode,
          origin,
          dryRun,
          authorityStatus: safeAuthority.status,
          violationCount: safeAuthority.violations.length,
          violationTypes: safeAuthority.violations.map(violation => violation.type).join(','),
          changedPathsCount: changedPaths.length,
          hasExpectedVersion: Boolean(syncContract?.expectedVersion),
          mutationId: normalizeShortString(syncContract?.mutationId) || null,
          activePatients: safeCoverage.activePatients,
          canonicalEpisodeIds: safeCoverage.canonicalEpisodeIds,
          fallbackEpisodeKeys: safeCoverage.fallbackEpisodeKeys,
          degenerateFallbackEpisodeKeys: safeCoverage.degenerateFallbackEpisodeKeys,
          // Split-day counters (clinicalDerivedStore); absent on legacy days.
          ...(clinicalDerived || {}),
        },
      });
  } catch (error) {
    console.warn(
      'Failed to record daily record authority telemetry',
      sanitizeLogValue({ date, error })
    );
  }
};

/**
 * @param {{
 *   docRef: FirestoreDocumentRefLike,
 *   date: string,
 *   pendingHistoryData: JsonRecord | null,
 * }} params
 * @returns {Promise<number>}
 */
const writePostCommitHistorySnapshot = async ({ docRef, date, pendingHistoryData }) => {
  if (!pendingHistoryData) return 0;
  const historyStartedAt = Date.now();
  try {
    await docRef.collection('history').doc(new Date().toISOString()).set(pendingHistoryData);
  } catch (historyError) {
    console.error(
      'Daily record history snapshot failed after commit',
      sanitizeLogValue({ date, error: historyError })
    );
  }
  return Date.now() - historyStartedAt;
};

/**
 * @param {{
 *   firestore: FirestoreLike,
 *   docRef: FirestoreDocumentRefLike,
 *   date: string,
 *   mode: string,
 *   origin: string,
 *   dryRun: boolean,
 *   authority: ClinicalAuthorityResult,
 *   coverage: ClinicalEpisodeCoverage,
 *   syncContract?: SyncContractInput,
 *   operation?: string,
 *   revision?: number,
 *   mutationId?: string,
 *   recordState?: AuthorityRecordState,
 *   pendingHistoryData: JsonRecord | null,
 *   startedAt: number,
 *   timings: AuthorityTimings,
 *   clinicalDerived?: JsonRecord | null,
 * }} params
 * @returns {Promise<AuthorityResponse>}
 */
const finalizeDailyRecordWriteSuccess = async ({
  firestore,
  docRef,
  date,
  mode,
  origin,
  dryRun,
  authority,
  coverage,
  syncContract,
  operation,
  revision,
  mutationId,
  recordState,
  pendingHistoryData,
  startedAt,
  timings,
  clinicalDerived,
}) => {
  await Promise.all([
    writePostCommitHistorySnapshot({ docRef, date, pendingHistoryData }),
    recordAuthorityTelemetry({
      firestore,
      date,
      mode,
      origin,
      dryRun,
      authority,
      coverage,
      syncContract,
      operation,
      status: 'success',
      startedAt,
      timings,
      clinicalDerived,
    }),
  ]);
  return buildAuthorityResponse({
    date,
    mode,
    authority,
    coverage,
    revision,
    mutationId,
    recordState,
  });
};

/**
 * @param {{
 *   error: unknown,
 *   firestore: FirestoreLike,
 *   email: string,
 *   date: string,
 *   mode: string,
 *   origin: string,
 *   dryRun: boolean,
 *   authority?: ClinicalAuthorityResult,
 *   coverage?: ClinicalEpisodeCoverage,
 *   syncContract?: SyncContractInput,
 *   operation?: string,
 *   startedAt: number,
 *   timings: AuthorityTimings,
 *   clinicalDerived?: JsonRecord | null,
 *   logLabel: string,
 *   internalMessage: string,
 * }} params
 * @returns {Promise<never>}
 */
const handleDailyRecordWriteFailure = async ({
  error,
  firestore,
  email,
  date,
  mode,
  origin,
  dryRun,
  authority,
  coverage,
  syncContract,
  operation,
  startedAt,
  timings,
  clinicalDerived,
  logLabel,
  internalMessage,
}) => {
  const handledError = asSpecialtyHttpsError(error);
  if (handledError instanceof HttpsError) {
    await recordAuthorityTelemetry({
      firestore,
      date,
      mode,
      origin,
      dryRun,
      authority,
      coverage,
      syncContract,
      operation,
      status: 'failure',
      errorCode: handledError.code,
      errorMessage: handledError.message,
      startedAt,
      timings,
      clinicalDerived,
    });
    throw handledError;
  }

  console.error(logLabel, sanitizeLogValue({ email, date, error: handledError }));
  throw new HttpsError('internal', internalMessage);
};

module.exports = {
  asSpecialtyHttpsError,
  buildAuthorityResponse,
  finalizeDailyRecordWriteSuccess,
  handleDailyRecordWriteFailure,
  idempotentAuthority,
  recordAuthorityTelemetry,
  sanitizeTelemetryErrorMessage,
  writePostCommitHistorySnapshot,
};
