const { digestValue } = require('./rayenClinicalEnrichmentPolicy');

// v3: parity compares the combined view (episode documents over the day, phase 1a D13). Only
// split days report it, so unmarked days keep their v2 evidence exactly as before.
const PARITY_CONTRACT_VERSION = 3;
const UNSPLIT_PARITY_CONTRACT_VERSION = 2;

/** @type {Readonly<{ mismatchTargetCount: number, mismatchFieldCount: number, mismatchDeviceFieldCount: number, mismatchScoreFieldCount: number, mismatchVitalFieldCount: number, mismatchCheckpointFieldCount: number }>} */
const EMPTY_PARITY_DIAGNOSTICS = Object.freeze({
  mismatchTargetCount: 0,
  mismatchFieldCount: 0,
  mismatchDeviceFieldCount: 0,
  mismatchScoreFieldCount: 0,
  mismatchVitalFieldCount: 0,
  mismatchCheckpointFieldCount: 0,
});

/**
 * @typedef {{
 *   bedId?: string;
 *   clinicalCrib?: boolean;
 *   fields: Record<string, unknown>;
 * }} EnrichmentTargetSummaryInput
 */

/** @param {readonly EnrichmentTargetSummaryInput[]} patches */
const countFields = patches =>
  patches.reduce((total, target) => total + Object.keys(target.fields).length, 0);

/** @param {unknown} value */
const correlationId = value =>
  typeof value === 'string' && value.length > 0 ? digestValue(value).slice(0, 16) : null;

/** @param {{ date?: unknown; authorityDate?: unknown }} input */
const resolveTargetScope = ({ date, authorityDate }) =>
  typeof date === 'string' && typeof authorityDate === 'string' && date !== authorityDate
    ? 'historical'
    : 'current';

/**
 * @param {{ targetScope: string }} requestSummary
 * @param {number} transactionAttempts
 */
const buildPersistenceFailureDetails = (requestSummary, transactionAttempts) => ({
  targetScope: requestSummary.targetScope,
  transactionAttempts,
  transactionRetries: Math.max(0, transactionAttempts - 1),
});

/** @param {unknown} rawData */
const summarizeRequest = rawData => {
  const data =
    rawData && typeof rawData === 'object' && !Array.isArray(rawData)
      ? /** @type {Record<string, unknown>} */ (rawData)
      : {};
  /** @type {Array<Record<string, unknown>>} */
  const patches = Array.isArray(data.patches) ? data.patches : [];
  /** @type {Array<Record<string, unknown>>} */
  const checkpoints = Array.isArray(data.checkpoints) ? data.checkpoints : [];
  const targetKeys = new Set(
    [...patches, ...checkpoints].map(
      target =>
        `${String(target?.bedId || '')}|${target?.clinicalCrib === true ? 'crib' : 'patient'}`
    )
  );
  const clinicalKeys = new Set(
    patches.map(
      target =>
        `${String(target?.bedId || '')}|${target?.clinicalCrib === true ? 'crib' : 'patient'}`
    )
  );
  const date =
    typeof data?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : null;
  const mode = data?.mode === 'enforced' ? data.mode : 'invalid';
  return {
    date,
    mode,
    dryRun: false,
    targetCount: targetKeys.size,
    clinicalTargetCount: clinicalKeys.size,
    checkpointTargetCount: checkpoints.length,
    checkpointOnlyTargetCount: [...targetKeys].filter(key => !clinicalKeys.has(key)).length,
    fieldCount:
      patches.reduce(
        (total, target) =>
          total +
          (target?.fields && typeof target.fields === 'object' && !Array.isArray(target.fields)
            ? Object.keys(target.fields).length
            : 0),
        0
      ) + checkpoints.length,
    clinicalCribCount: patches.filter(target => target?.clinicalCrib === true).length,
    hasExpectedVersion: typeof data?.expectedLastUpdated === 'string',
    hasBaseRevision:
      data?.baseRevision !== undefined && data?.baseRevision !== null && data?.baseRevision !== '',
    fieldContractVersion:
      data?.fieldContractVersion === 2 || data?.fieldContractVersion === 3
        ? data.fieldContractVersion
        : null,
    versionGuardEnforced: mode === 'enforced',
    targetScope: resolveTargetScope(data || {}),
    runCorrelationId: correlationId(data?.runId),
    mutationCorrelationId: correlationId(data?.mutationId),
  };
};

/**
 * @param {{
 *   date: string;
 *   authorityDate: string;
 *   mode: string;
 *   targets: EnrichmentTargetSummaryInput[];
 *   patches: EnrichmentTargetSummaryInput[];
 *   checkpoints: EnrichmentTargetSummaryInput[];
 *   expectedLastUpdated?: string;
 *   baseRevision?: number | string;
 *   fieldContractVersion: number;
 *   runId?: string;
 *   mutationId?: string;
 * }} payload
 */
const summarizePayload = payload => ({
  date: payload.date,
  mode: payload.mode,
  dryRun: false,
  targetCount: payload.targets.length,
  clinicalTargetCount: payload.patches.length,
  checkpointTargetCount: payload.checkpoints.length,
  checkpointOnlyTargetCount: payload.checkpoints.filter(
    target =>
      !payload.patches.some(
        patch => patch.bedId === target.bedId && patch.clinicalCrib === target.clinicalCrib
      )
  ).length,
  fieldCount: countFields(payload.targets),
  clinicalCribCount: payload.targets.filter(target => target.clinicalCrib).length,
  hasExpectedVersion: Boolean(payload.expectedLastUpdated),
  hasBaseRevision: payload.baseRevision !== undefined,
  fieldContractVersion: payload.fieldContractVersion,
  versionGuardEnforced: true,
  targetScope: resolveTargetScope(payload),
  runCorrelationId: correlationId(payload.runId),
  mutationCorrelationId: correlationId(payload.mutationId),
});

/**
 * @typedef {{
 *   callbackMs: number;
 *   documentReadMs: number;
 *   specialtyAuditMs: number;
 *   otherCallbackMs?: number;
 *   outsideCallbackMs?: number;
 * }} TransactionTimingsMs
 */

/** @param {() => number} monotonicNow */
const createEnrichmentTimingTracker = monotonicNow => {
  const handlerStartedAt = monotonicNow();
  /** @param {number} start */
  const elapsed = start => Math.max(0, Math.round(monotonicNow() - start));
  /** @type {Record<string, number>} */
  const serverTimingsMs = {};
  /** @type {TransactionTimingsMs | undefined} */
  let transactionTimingsMs;
  let phaseStartedAt = handlerStartedAt;
  /** @type {string | null} */
  let phase = 'authorizationMs';

  return {
    serverTimingsMs,
    getTransactionTimings: () => transactionTimingsMs,
    /** @param {string} nextPhase */
    beginPhase(nextPhase) {
      phase = nextPhase;
      phaseStartedAt = monotonicNow();
    },
    /** @param {string} name */
    finishPhase(name) {
      serverTimingsMs[name] = elapsed(phaseStartedAt);
      phase = null;
    },
    finishActivePhase() {
      if (phase) serverTimingsMs[phase] = elapsed(phaseStartedAt);
    },
    finishHandler() {
      serverTimingsMs.handlerMs = elapsed(handlerStartedAt);
    },
    startTransaction() {
      phase = 'transactionMs';
      phaseStartedAt = monotonicNow();
      transactionTimingsMs = { callbackMs: 0, documentReadMs: 0, specialtyAuditMs: 0 };
    },
    /** @param {number} callbackStartedAt */
    recordCallbackDuration(callbackStartedAt) {
      if (transactionTimingsMs) {
        transactionTimingsMs.callbackMs += Math.max(0, monotonicNow() - callbackStartedAt);
      }
    },
    /**
     * @template T
     * @param {'callbackMs' | 'documentReadMs' | 'specialtyAuditMs'} key
     * @param {() => Promise<T>} operation
     * @returns {Promise<T>}
     */
    async measureTransactionOperation(key, operation) {
      const start = monotonicNow();
      try {
        return await operation();
      } finally {
        if (transactionTimingsMs) {
          transactionTimingsMs[key] += Math.max(0, monotonicNow() - start);
        }
      }
    },
    finalizeTransactionTimings() {
      if (!transactionTimingsMs) return;
      const { callbackMs, documentReadMs, specialtyAuditMs } = transactionTimingsMs;
      transactionTimingsMs = {
        callbackMs: Math.round(callbackMs),
        documentReadMs: Math.round(documentReadMs),
        specialtyAuditMs: Math.round(specialtyAuditMs),
        otherCallbackMs: Math.max(0, Math.round(callbackMs - documentReadMs - specialtyAuditMs)),
        // Includes SDK commit, retries/backoff and scheduling; not a pure commit measurement.
        outsideCallbackMs: Math.max(
          0,
          Math.round((serverTimingsMs.transactionMs || 0) - callbackMs)
        ),
      };
    },
  };
};

module.exports = {
  PARITY_CONTRACT_VERSION,
  UNSPLIT_PARITY_CONTRACT_VERSION,
  EMPTY_PARITY_DIAGNOSTICS,
  countFields,
  resolveTargetScope,
  buildPersistenceFailureDetails,
  summarizeRequest,
  summarizePayload,
  createEnrichmentTimingTracker,
};
