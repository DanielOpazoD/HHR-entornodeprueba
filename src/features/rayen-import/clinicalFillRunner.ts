import type { PatientData } from '@/types/domain/patient';

import { collectClinicalFillStaffing } from './domain/clinicalFillStaffing';
import { needsClinicalRead } from './contracts/clinicalReadSelection';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { mergeClinicalDeviceRead } from './domain/mergeClinicalDeviceRead';
import { mergeReportScales } from './domain/mergeReportScales';
import { parseHistoryScales } from './mapping/parseHistoryScales';
import { parseEvaluationScales } from './mapping/parseEvaluationScales';
import { mergeScaleSources } from './mapping/mergeScaleSources';
import { parseVitalSigns } from './mapping/parseVitalSigns';
import { mergeVitalSources, parseHistoryVitalSigns } from './mapping/parseHistoryVitalSigns';
import { parseClinicalAlerts } from './mapping/parseClinicalAlerts';
import { mergeReportVitals } from './domain/mergeReportVitals';
import { inferNursingShifts, type NursingActivityObservation } from './domain/inferNursingShifts';
import { createConcurrencyGate } from './domain/concurrencyGate';
import { parseFluidBalance } from './mapping/parseFluidBalance';
import { decodeClinicalReadRejection } from './domain/clinicalReadRetry';
import { decodeClinicalReadFailure, type ClinicalReadFailure } from './contracts/clinicalReadError';
import { readClinicalPatientSources } from './domain/clinicalPatientReaders';
import { collectClinicalFillCandidates } from './domain/clinicalFillCandidates';
import { createClinicalCheckpointAccumulator } from './domain/clinicalCheckpointAccumulator';
import { createClinicalWriteCoordinator } from './domain/clinicalWriteCoordinator';
import type {
  ClinicalFillDeps,
  ClinicalFillError,
  ClinicalFillPatchOperation,
  ClinicalFillProgress,
  ClinicalFillSummary,
} from './contracts/clinicalFillContracts';
import {
  createClinicalFillPerformance,
  createClinicalFillSummary,
} from './domain/clinicalFillPerformance';
import { persistClinicalBatch } from './domain/clinicalBatchPersistence';
import {
  confirmAuthoritativeHistoryResponse,
  resolveClinicalHistoryReadPolicy,
} from './domain/clinicalHistoryReadPolicy';
import { buildClinicalPatientPatch } from './domain/clinicalPatientPatch';
import { createClinicalCudyrCoordinator } from './domain/clinicalCudyrCoordinator';
import { buildClinicalFillError } from './observability/rayenSyncDiagnostics';
import { collectCudyrCaptureEpisodes } from './domain/cudyrCapturePlan';
import { startCudyrSyncCapture } from './domain/startCudyrSyncCapture';

export type {
  ClinicalFillDeps,
  ClinicalFillBatchApplyResult,
  ClinicalFillError,
  ClinicalFillPatchOperation,
  ClinicalFillPatchTarget,
  ClinicalFillProgress,
  ClinicalFillSummary,
  HistoricalCudyrApplyResult,
  HistoricalCudyrBatchExecutionResult,
  HistoricalCudyrBatchItem,
  HistoricalCudyrBatchItemResult,
} from './contracts/clinicalFillContracts';

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// Preserve the old text classifier for senders without explicit codes.
const rejectedFailure = (reason: unknown) =>
  reason && typeof reason === 'object' && 'errorCode' in reason && reason.errorCode !== undefined
    ? decodeClinicalReadRejection(reason)
    : message(reason);

const readFailure = (result: PromiseSettledResult<ClinicalReadFailure> | { status: 'skipped' }) => {
  if (result.status === 'skipped') return undefined;
  if (result.status === 'rejected') return rejectedFailure(result.reason);
  return result.value.errorCode !== undefined ? result.value : result.value.error;
};

const READ_CONCURRENCY = 4;
export { countClinicalFillEligiblePatients } from './domain/clinicalFillCandidates';
export { createClinicalFillWatchdog } from './domain/clinicalFillWatchdog';
export { retryFieldConflicts } from './hooks/clinicalFieldConflictRetry';
export { extractDeviceTextItems } from './mapping/extractDeviceTextItems';
export {
  createDailyCudyrRecoveryReader,
  collectDailyCudyrRecoveryEpisodes,
} from './hooks/dailyCudyrRecoveryReader';

export const runClinicalFill = async (
  record: DailyRecord,
  fecha: string,
  deps: ClinicalFillDeps,
  onProgress?: (progress: ClinicalFillProgress) => void
): Promise<ClinicalFillSummary> => {
  const importRiskScales = deps.riskScaleSource !== 'hhr';
  const eligible = collectClinicalFillCandidates(record, deps.allowedClinicalEpisodeIds);
  // Verification consumes fresh clinical sources. Load it before any reads or writes begin.
  const carryover = eligible.some(({ patient }) => patient.clinicalCarryover)
    ? await import('./domain/clinicalCarryoverVerification')
    : undefined;
  const captureEpisodes = deps.archiveCudyrCapture ? collectCudyrCaptureEpisodes(record) : [];
  const needs = (encId: string, source: Parameters<typeof needsClinicalRead>[2]) =>
    needsClinicalRead(deps.pendingReads, encId, source);
  const cudyrEpisodeIds = eligible.flatMap(({ patient }) =>
    patient.clinicalEpisodeId && needs(patient.clinicalEpisodeId, 'cudyr')
      ? [patient.clinicalEpisodeId]
      : []
  );
  const eligibleEpisodeIds = new Set(eligible.map(({ patient }) => patient.clinicalEpisodeId));
  const bedEpisodeIds = new Set(
    Object.values(record.beds).flatMap(patient => [
      patient.clinicalEpisodeId,
      patient.clinicalCrib?.clinicalEpisodeId,
    ])
  );
  const historicalCudyrEpisodeIds = (
    deps.historicalCudyrEpisodeIds ??
    (deps.allowedClinicalEpisodeIds ? cudyrEpisodeIds : collectCudyrCaptureEpisodes(record))
  ).filter(id => needs(id, 'cudyr') && (eligibleEpisodeIds.has(id) || !bedEpisodeIds.has(id)));
  const historicalOnlyCount = new Set(
    historicalCudyrEpisodeIds.filter(id => !eligibleEpisodeIds.has(id))
  ).size;
  const summary = createClinicalFillSummary(eligible.length + historicalOnlyCount);
  const readsStaffing = eligible.some(({ patient }) =>
    needs(patient.clinicalEpisodeId!, 'history')
  );
  const performance = createClinicalFillPerformance(deps.monotonicNow);
  if (
    eligible.length === 0 &&
    captureEpisodes.length === 0 &&
    historicalCudyrEpisodeIds.length === 0
  ) {
    if (!deps.pendingReads)
      summary.staffingProposal = inferNursingShifts([], fecha, deps.nurseCatalog, deps.tensCatalog);
    summary.performance = performance.finish(summary.incremental!);
    return summary;
  }
  const { preflight: cudyrPreflight, archive: permanentArchive } = startCudyrSyncCapture({
    record,
    censusDate: record.date,
    deps,
    captureEpisodes,
    needsRead: Boolean(
      cudyrEpisodeIds.length || captureEpisodes.length || historicalCudyrEpisodeIds.length
    ),
    trackRequest: performance.trackRequest,
    recordTimeout: performance.recordTimeout,
    measure: performance.timeStage,
  });
  const nursingObservations: NursingActivityObservation[] = [];
  const gate = () => createConcurrencyGate(READ_CONCURRENCY, deps.signal);
  const [withDeviceReadSlot, withHistoryReadSlot] = [gate(), gate()];
  const [withFormsReadSlot, withBundleReadSlot] = [gate(), gate()];
  const writes = createClinicalWriteCoordinator(
    summary.incremental!,
    performance.writeObserver,
    deps.signal
  );
  const pendingBatch: ClinicalFillPatchOperation[] = [];
  const cudyr = cudyrPreflight.then(async ({ source, unavailableError }) => {
    if (unavailableError) summary.errors.unshift(unavailableError);
    const recovery = await deps.recoverMissingCudyr?.(record, historicalCudyrEpisodeIds, source);
    if (recovery) summary.errors.push(...recovery.errors);
    return createClinicalCudyrCoordinator({
      censusDate: record.date,
      clinicalEpisodeIds: [...new Set([...cudyrEpisodeIds, ...historicalCudyrEpisodeIds])],
      source,
      recovery,
      applyBatch: deps.applyHistoricalCudyrBatch,
      enqueueWrite: operation => writes.enqueue(operation, { scope: 'historical' }),
      onPersistenceEvidence: performance.recordPersistenceEvidence,
      onRetries: performance.recordRetries,
      onHistoricalPatch: performance.recordHistoricalPatch,
      onAdministrativeOverridePreserved: performance.recordAdministrativeOverridePreserved,
      onError: error => summary.errors.push(error),
    });
  });
  let done = 0;
  const report = () => void onProgress?.({ done: ++done, total: summary.total });
  const fillPatient = async (
    bedId: string,
    patient: PatientData,
    clinicalCrib: boolean
  ): Promise<void> => {
    const encId = patient.clinicalEpisodeId;
    if (!encId) return;
    const reportPatientError = (
      source: ClinicalFillError['source'],
      failure: string | ClinicalReadFailure
    ): void => {
      const { error, errorCode } =
        typeof failure === 'string'
          ? { error: failure }
          : failure.errorCode === undefined
            ? failure
            : decodeClinicalReadFailure(failure);
      summary.errors.push(
        buildClinicalFillError({
          bedId,
          clinicalEpisodeId: encId,
          source,
          error: error || 'No se pudo verificar la fuente.',
          ...(errorCode && {
            cause: errorCode,
            reason: errorCode === 'source_timeout' ? 'source_timeout' : 'source_unavailable',
          }),
        })
      );
    };
    let merged = patient;
    let historicalCudyrPatched = false;
    const recordIncrementalFacts = createClinicalCheckpointAccumulator(
      patient,
      summary.incremental!,
      clinicalSyncCheckpoint => {
        merged = { ...merged, clinicalSyncCheckpoint };
      }
    );
    const historyReadPolicy = resolveClinicalHistoryReadPolicy(
      patient.clinicalSyncCheckpoint,
      fecha,
      deps.now()
    );
    // La cama sigue ocupada hasta el egreso administrativo. La dotación y CUDYR
    // siguen siendo del día, pero los signos y escalas del episodio ya están cerrados.
    const closure = patient.dischargeVerification;
    const clinicallyClosed =
      closure?.encounterId === encId && closure.nursingEpicrisis === 'confirmed';
    const [deviceResult, historyResult, formsResult, alertsRead, fluidBalanceRead] =
      await readClinicalPatientSources({
        encId,
        fecha,
        lookbackDays: historyReadPolicy.lookbackDays,
        pendingReads: deps.pendingReads,
        clinicallyClosed,
        deps,
        performance,
        slots: {
          devices: withDeviceReadSlot,
          history: withHistoryReadSlot,
          forms: withFormsReadSlot,
          bundle: withBundleReadSlot,
        },
      });
    if (deviceResult.status === 'rejected') {
      reportPatientError('devices', rejectedFailure(deviceResult.reason));
    } else if (deviceResult.status === 'fulfilled') {
      try {
        merged = mergeClinicalDeviceRead(
          merged,
          deviceResult.value,
          fecha,
          deps,
          carryover,
          deviceConflict => {
            summary.errors.push({
              source: 'devices',
              reason: 'structural_conflict',
              bedId,
              clinicalEpisodeId: encId,
              deviceConflict,
              message: 'Los dispositivos difieren de la confirmación de enfermería.',
            });
          }
        );
      } catch (error) {
        reportPatientError('devices', message(error));
      }
    }
    // Eloísa lists the alerts active now: a failed, skipped or missing read keeps the stored ones
    // and the next sync reads them again. Only its timeout is counted, as for the other sources.
    performance.recordTimeout(alertsRead?.errorCode ?? alertsRead?.error);
    if (alertsRead && !alertsRead.error && !alertsRead.errorCode && !alertsRead.skipped) {
      const clinicalAlerts = parseClinicalAlerts(alertsRead.alerts);
      if (clinicalAlerts !== null) merged = { ...merged, clinicalAlerts };
    }
    performance.recordTimeout(fluidBalanceRead?.errorCode ?? fluidBalanceRead?.error);
    if (fluidBalanceRead?.error || fluidBalanceRead?.errorCode) {
      reportPatientError('fluid_balance', fluidBalanceRead);
    }
    if (fluidBalanceRead && !fluidBalanceRead.error && !fluidBalanceRead.errorCode) {
      try {
        if (fluidBalanceRead.censusDate !== fecha)
          throw new Error('El balance corresponde a otro día.');
        merged = { ...merged, fluidBalance: parseFluidBalance(fluidBalanceRead.entries, fecha) };
      } catch {
        reportPatientError(
          'fluid_balance',
          'No se pudo verificar el período o los registros del balance.'
        );
      }
    }
    // One forms read supplies both scales and vital signs.
    const formsReadError = readFailure(formsResult);
    if (formsResult.status === 'fulfilled')
      performance.recordTimeout(formsResult.value.errorCode ?? formsResult.value.error);
    if (formsReadError) {
      if (importRiskScales) reportPatientError('scales', formsReadError);
      reportPatientError('vitals', formsReadError);
    }
    const forms =
      formsResult.status === 'fulfilled' && !formsReadError ? formsResult.value.forms : [];
    const historyReadError = readFailure(historyResult);
    if (historyResult.status === 'fulfilled')
      performance.recordTimeout(historyResult.value.errorCode ?? historyResult.value.error);
    if (historyReadError) {
      if (importRiskScales && !clinicallyClosed) reportPatientError('scales', historyReadError);
      reportPatientError('staffing', historyReadError);
      if (!clinicallyClosed) reportPatientError('vitals', historyReadError);
    }
    const historyAvailable = historyResult.status === 'fulfilled' && !historyReadError;
    const historyAuthoritative = historyAvailable && !clinicallyClosed;
    const formsAuthoritative = formsResult.status === 'fulfilled' && !formsReadError;
    const historyAuthoritativeWindow = historyAvailable
      ? confirmAuthoritativeHistoryResponse(historyReadPolicy, historyResult.value)
      : undefined;
    // A successful HTTP response is not a full validation unless the extension certifies the exact
    // coverage boundaries. This remains false when a request crosses a Rapa Nui calendar boundary.
    const historyFullValidationAt = historyAuthoritativeWindow
      ? historyReadPolicy.fullValidationAt
      : undefined;
    const scalesFullValidationAt = formsAuthoritative ? historyFullValidationAt : undefined;
    const scalesAuthoritativeWindow = formsAuthoritative ? historyAuthoritativeWindow : undefined;
    if (historyAvailable) {
      for (const activity of historyResult.value.nursingActivity ?? []) {
        nursingObservations.push({ ...activity, encounterId: encId });
      }
      recordIncrementalFacts(
        'staffing',
        (historyResult.value.nursingActivity ?? []).map(activity => ({
          watermark: activity.recordedAt,
          value: activity,
        })),
        {
          fullValidationAt: historyFullValidationAt,
          fullValidationAttemptAt: historyReadPolicy.fullValidationAttemptAt,
          fullValidationLookbackDays: historyReadPolicy.lookbackDays,
        }
      );
    }

    // Local scores must survive even a complete remote window with no applications.
    if (importRiskScales) {
      try {
        // Union BOTH scale sources — neither is complete on its own.
        const historyScales = historyAuthoritative
          ? parseHistoryScales(historyResult.value.events)
          : [];
        const summaryScales = parseEvaluationScales(forms);
        const scales = mergeScaleSources(historyScales, summaryScales);
        // Always canonicalize, even without new scales: older versions persisted one Rayen
        // application twice under different form authors, and that duplicate must not linger.
        if (historyAuthoritative || formsAuthoritative) {
          merged = mergeReportScales(merged, scales, {
            censusIsoDay: fecha,
            sourceCompleteness: scalesAuthoritativeWindow ? 'authoritative' : 'partial',
            ...(scalesAuthoritativeWindow
              ? {
                  authoritativeWindowStartIsoDay: scalesAuthoritativeWindow.startIsoDay,
                  authoritativeWindowEndIsoDay: scalesAuthoritativeWindow.endIsoDay,
                }
              : {}),
          });
        }
        if (historyAuthoritative && formsAuthoritative) {
          recordIncrementalFacts(
            'scales',
            scales.map(scale => ({
              sourceId: `${scale.code}:${scale.encounterEventId}:${scale.sourceOrder ?? 0}`,
              watermark: scale.encounterEventId,
              value: scale,
            })),
            {
              fullValidationAt: scalesFullValidationAt,
              fullValidationAttemptAt: historyReadPolicy.fullValidationAttemptAt,
              fullValidationLookbackDays: historyReadPolicy.lookbackDays,
            }
          );
        }
      } catch (error) {
        reportPatientError('scales', message(error));
      }
    }

    try {
      const historyVitals = historyAuthoritative
        ? parseHistoryVitalSigns(historyResult.value.vitalEvents)
        : [];
      const formVitals = formsAuthoritative ? parseVitalSigns(forms) : [];
      const vitals = mergeVitalSources(formVitals, historyVitals);
      if (formsAuthoritative || (historyAuthoritative && historyVitals.length > 0)) {
        merged = carryover?.verifyCarriedVitals(merged, vitals) ?? merged;
        merged = mergeReportVitals(merged, vitals, fecha);
        if (formsAuthoritative && historyAuthoritative) {
          recordIncrementalFacts(
            'vitals',
            vitals.map(vital => ({
              sourceId: vital.sourceEventId,
              watermark: vital.sourceEventId ?? `${vital.recordedDate}|${vital.recordedAt}`,
              value: vital,
            }))
          );
        }
      }
    } catch (error) {
      reportPatientError('vitals', message(error));
    }

    try {
      const cudyrResult = needs(encId, 'cudyr')
        ? await cudyr.then(coordinator => coordinator.apply(merged, encId, bedId))
        : { patient: merged, historicalChanged: false };
      merged = cudyrResult.patient;
      historicalCudyrPatched = cudyrResult.historicalChanged;
    } catch (error) {
      reportPatientError('cudyr', message(error));
    }

    if (merged === patient) {
      if (historicalCudyrPatched) summary.patched += 1;
      return;
    }

    const { patch, checkpointChanged, clinicalFieldCount } = buildClinicalPatientPatch(
      patient,
      merged,
      bedId,
      clinicalCrib
    );
    if (Object.keys(patch).length === 0) return;

    pendingBatch.push({
      patch,
      clinicalFieldCount,
      checkpointChanged,
      target: {
        censusDate: fecha,
        bedId,
        clinicalEpisodeId: encId,
        ...(clinicalCrib ? { clinicalCrib: true as const } : {}),
      },
    });
    if (historicalCudyrPatched && clinicalFieldCount === 0) summary.patched += 1;
  };

  await Promise.all(
    eligible.map(({ bedId, patient, clinicalCrib }) =>
      fillPatient(bedId, patient, clinicalCrib).finally(report)
    )
  );

  // `nursingObservations` is complete once per-patient reads finish. Start staff catalog
  // registration right away so it overlaps with historical CUDYR and the clinical batch save
  // instead of adding its latency to `closeWait`.
  const staffingPromise = readsStaffing
    ? performance.timeStage('staffRegistration', () =>
        collectClinicalFillStaffing(nursingObservations, fecha, deps)
      )
    : null;

  summary.patched += await (await cudyr).completeHistorical();
  if (historicalOnlyCount) {
    done += historicalOnlyCount;
    onProgress?.({ done, total: summary.total });
  }

  const batchPersistence = await persistClinicalBatch({
    operations: pendingBatch,
    persist: deps.persistBatch,
    applyWithMetrics: operation => writes.applyBatch(operation, { scope: 'current' }),
    recordRetries: performance.recordRetries,
    recordPersistenceEvidence: performance.recordPersistenceEvidence,
    signal: deps.signal,
  });
  summary.patched += batchPersistence.patched;
  summary.errors.push(...batchPersistence.errors);
  if (summary.incremental && batchPersistence.batch) {
    summary.incremental.batch = batchPersistence.batch;
    summary.incremental.clinicalTargets = batchPersistence.batch.clinicalTargets;
    summary.incremental.checkpointOnlyTargets = batchPersistence.batch.checkpointOnlyTargets;
  }

  // After the save the run only waits for any remaining staff registry or CUDYR archive work
  // that already started earlier; `closeWait` is that trailing wait before the run closes.
  const cudyrSource = await performance.timeStage('closeWait', async () => {
    if (staffingPromise) {
      const staffing = await staffingPromise;
      summary.staffingProposal = staffing.proposal;
      if (staffing.error) summary.errors.push(staffing.error);
    }
    const { source } = await cudyrPreflight;
    summary.errors.push(...(await permanentArchive));
    return source;
  });
  const cudyrCacheHits = cudyrSource.historyAvailable ? Math.max(0, cudyrEpisodeIds.length - 1) : 0;
  summary.performance = performance.finish(summary.incremental!, cudyrCacheHits);

  return summary;
};
