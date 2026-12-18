import type {
  ClinicalReadErrorCode,
  RayenApplyFailureReason,
  RayenCaptureFailureCheck,
  RayenSyncFailureReason,
  RayenSyncIssueCauseKey,
  RayenSyncIssueReason,
  RayenSyncIssueSource,
} from '@/types/domain/rayenSync';
import type { ClinicalFillError } from '../contracts/clinicalFillContracts';
import { logger } from '@/services/utils/loggerService';

import {
  type RAYEN_SYNC_ERROR_KINDS,
  sanitizeOperationalTelemetryContextValues,
} from '@/shared/observability/operationalTelemetryPrivacy';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';

const rayenSyncLogger = logger.child('RayenSync');

export type RayenSyncOperationalErrorKind = (typeof RAYEN_SYNC_ERROR_KINDS)[number];

export type RayenSyncDiagnosticCode =
  | 'clinical_batch_base_rebased'
  | 'clinical_batch_base_refresh_failed'
  | 'clinical_batch_local_refresh_deferred'
  | 'clinical_fill_failed'
  | 'clinical_fill_partial'
  | 'clinical_fill_queue_task_failed'
  | 'clinical_fill_stage_timeout'
  | 'sync_stage_transition_rejected'
  | 'clinical_fill_superseded'
  | 'clinical_record_load_failed'
  | 'sync_audit_event_missing'
  | 'sync_audit_persist_failed'
  | 'sync_audit_terminal_recovery_failed';

export type RayenSyncTerminalOutcome = 'complete' | 'partial' | 'failed' | 'cancelled';

interface RayenSyncDiagnosticData {
  date?: string;
  runId?: string;
  batchRunId?: string;
  outcome?: RayenSyncTerminalOutcome;
  failureReason?: RayenSyncFailureReason;
  /** Which capture check failed; bounded code, never the extension's message. */
  captureCheck?: RayenCaptureFailureCheck;
  cancellationReason?: 'operator' | 'superseded';
  errorKind?: RayenSyncOperationalErrorKind;
  issueReason?: RayenSyncIssueReason;
  issueCount?: number;
  patientCount?: number;
  /** Issue counts by `source:cause`; last in the context so a full context drops them first. */
  issueCauses?: Partial<Record<RayenSyncIssueCauseKey, number>>;
  batchMode?: 'enforced';
  durationMs?: number;
  /** Stage names of a transition the execution graph refused. */
  from?: string | null;
  to?: string;
}

const errorText = (error: unknown): string => {
  const candidate = error as { code?: unknown; name?: unknown; message?: unknown } | null;
  return [candidate?.code, candidate?.name, candidate?.message]
    .map(value => String(value ?? '').toLowerCase())
    .join(' ');
};

/** Converts provider/runtime errors into a bounded category; raw messages never enter telemetry. */
export const classifyRayenSyncError = (error: unknown): RayenSyncOperationalErrorKind => {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'local_write_conflict' || code === 'local_write_failed') return code;
  if (code === 'daily_record_field_changed_elsewhere') return 'concurrency';
  const detail = errorText(error);
  if (
    /rayen-clinical-policy-changed|clinical_policy_unavailable|pol[ií]tica cl[ií]nica/.test(detail)
  ) {
    return 'policy_unavailable';
  }
  if (
    /\baborted\b|concurr|contention|modificado por otro usuario|actualiz[oó] hace un momento/.test(
      detail
    )
  ) {
    return 'concurrency';
  }
  // Antes de las reglas genéricas: un permission-denied caía en 'unexpected' y
  // el historial lo mostraba como «No se pudo aplicar el censo», idéntico a un
  // rechazo del servidor o a una caída de red. Diagnosticar la corrida fallida
  // del 01-09 exigió leer los logs de Cloud Functions para descubrir que ni
  // siquiera hubo llamada al servidor.
  if (/permission-denied|insufficient permissions|unauthenticated|permisos/.test(detail)) {
    return 'permission_denied';
  }
  if (/timeout|timed out|deadline|abort/.test(detail)) return 'timeout';
  if (/not-found|unimplemented|unsupported|no admite/.test(detail)) return 'unsupported';
  if (/unavailable|network|fetch|offline|cors|\b(?:502|503|504)\b/.test(detail)) {
    return 'unavailable';
  }
  if (/invalid|parity|confirmaci[oó]n/.test(detail)) return 'invalid_response';
  return 'unexpected';
};

/**
 * Causa persistida de un guardado que no se pudo aplicar. Sin esto el historial
 * archivaba siempre `apply_failed` («No se pudo aplicar el censo») y una sesión
 * sin permisos, un conflicto de escritura y una caída de red se veían idénticos.
 */
export const classifyRayenApplyFailureReason = (error: unknown): RayenApplyFailureReason => {
  // Otra corrida más reciente ya selló el censo: es un conflicto de escritura
  // en el que la otra ganó (sin reintento; ver rayenCensusPersistenceGuard).
  if (error instanceof Error && error.name === 'RayenRunSupersededError') return 'apply_conflict';
  const kind = classifyRayenSyncError(error);
  if (kind === 'permission_denied') return 'apply_unauthorized';
  if (kind === 'concurrency' || kind === 'local_write_conflict') return 'apply_conflict';
  return 'apply_failed';
};

/** Maps one runtime classification to the bounded cause persisted for the affected stage. */
export const classifyRayenSyncIssueReason = (
  source: RayenSyncIssueSource,
  error: unknown
): RayenSyncIssueReason => {
  const kind = classifyRayenSyncError(error);
  if (kind === 'concurrency') return 'concurrent_write';
  if (kind === 'timeout') return 'source_timeout';
  return source === 'patch' ? 'write_failed' : 'source_unavailable';
};

const BATCH_GUARDS: [RegExp, ClinicalReadErrorCode][] = [
  [/misma cama/, 'batch_bed_mixed'],
  [/cudyr (ya fue registrado|est[aá] protegido)|evidencia mensual/, 'batch_cudyr_changed'],
  [/campo cl[ií]nico cambi/, 'batch_field_changed'],
  [/episodio/, 'batch_episode_changed'],
  [/excede/, 'batch_too_large'],
  [/sesi[oó]n cambi/, 'session_changed'],
];

/**
 * Bounded cause of a clinical batch that was not saved, persisted with the issue so the next
 * occurrence says whether it was the network, the server or the batch itself. Never a raw message.
 */
export const classifyRayenWriteCause = (error: unknown): ClinicalReadErrorCode => {
  switch (classifyRayenSyncError(error)) {
    case 'unavailable':
    case 'policy_unavailable':
      return 'source_unavailable';
    case 'timeout':
      return 'source_timeout';
    case 'permission_denied':
      return 'permission_denied';
    case 'invalid_response':
      return 'invalid_response';
    case 'unsupported':
      return 'invalid_request';
    default:
      // Twice on 2026-11-06/07 a batch was refused ~13 s after a page load, before reaching the
      // server, and every refusal read 'unexpected'. Naming the guard says which one it was.
      return (
        (BATCH_GUARDS.find(([pattern]) => pattern.test(errorText(error))) ?? [])[1] ?? 'unexpected'
      );
  }
};

type ClinicalFillErrorInput = Omit<ClinicalFillError, 'message' | 'reason'> & {
  error: unknown;
  reason?: RayenSyncIssueReason;
};

/** Builds the transient error and freezes its persisted cause at the producer boundary. */
export const buildClinicalFillError = ({
  error,
  reason,
  ...scope
}: ClinicalFillErrorInput): ClinicalFillError => ({
  ...scope,
  reason: reason ?? classifyRayenSyncIssueReason(scope.source, error),
  message: error instanceof Error ? error.message : String(error),
});

const GLOBAL_CLINICAL_FILL_ERRORS = {
  clinical_record_load_failed: { source: 'census', reason: 'record_load_failed' },
  clinical_fill_busy: { source: 'patch', reason: 'sync_already_running' },
  unexpected_fill_failure: { source: 'patch', reason: 'unexpected' },
} as const satisfies Record<string, { source: RayenSyncIssueSource; reason: RayenSyncIssueReason }>;

export const buildGlobalClinicalFillError = (
  code: keyof typeof GLOBAL_CLINICAL_FILL_ERRORS
): ClinicalFillError =>
  buildClinicalFillError({ bedId: '*', ...GLOBAL_CLINICAL_FILL_ERRORS[code], error: code });

export const reportRayenSyncWarning = (
  code: RayenSyncDiagnosticCode,
  data: RayenSyncDiagnosticData = {}
): void => {
  rayenSyncLogger.warn(code, data);
};

interface RayenSyncTerminalRun {
  id: string;
  startedAt: string;
  source?: { extensionVersion?: string };
  extensionBuildId?: string;
}

/**
 * Which extension the computer ran, so a failed run says whether a fix did not work or the
 * extension was outdated. The server's privacy gate bounds both values; a local or legacy folder
 * that reports no well-formed value sends nothing.
 */
const extensionIdentity = ({ source, extensionBuildId }: RayenSyncTerminalRun) =>
  sanitizeOperationalTelemetryContextValues({
    extensionVersion: source?.extensionVersion,
    extensionBuild: extensionBuildId?.slice(0, 12),
  }).context;

export const reportRayenSyncTerminal = (
  run: RayenSyncTerminalRun,
  outcome: RayenSyncTerminalOutcome,
  data: Omit<RayenSyncDiagnosticData, 'runId' | 'outcome' | 'durationMs'> = {},
  completedAt = new Date().toISOString()
): void => {
  const durationMs = Math.max(0, Date.parse(completedAt) - Date.parse(run.startedAt));
  const payload = {
    ...data,
    runId: run.id,
    outcome,
    ...(Number.isFinite(durationMs) ? { durationMs } : {}),
  };
  // Production strips console output (`drop_console`), so a failed or partial run must also
  // leave a durable, privacy-safe trace that the health dashboard and the external telemetry
  // endpoint can see. Successes stay in the per-day history only.
  if (outcome === 'failed' || outcome === 'partial') {
    // A failed save still needs review even if the network timed out. Source reads retry separately.
    const issueReason =
      data.failureReason === 'apply_conflict'
        ? 'concurrent_write'
        : data.failureReason === 'apply_failed' && data.errorKind
          ? 'write_failed'
          : data.issueReason;
    recordOperationalTelemetry({
      category: 'integration',
      status: outcome,
      operation: 'rayen_sync_run',
      ...(data.date ? { date: data.date } : {}),
      issues: [issueReason ?? data.failureReason ?? outcome],
      context: {
        runId: run.id,
        outcome,
        ...(Number.isFinite(durationMs) ? { durationMs } : {}),
        ...(data.failureReason ? { failureReason: data.failureReason } : {}),
        ...(data.captureCheck ? { captureCheck: data.captureCheck } : {}),
        ...(issueReason ? { issueReason } : {}),
        ...(data.errorKind ? { errorKind: data.errorKind } : {}),
        ...(typeof data.issueCount === 'number' ? { issueCount: data.issueCount } : {}),
        ...(typeof data.patientCount === 'number' ? { patientCount: data.patientCount } : {}),
        ...extensionIdentity(run),
        ...data.issueCauses,
      },
    });
  }
  if (outcome === 'failed') {
    rayenSyncLogger.warn('run_terminal', payload);
    return;
  }
  rayenSyncLogger.info('run_terminal', payload);
};
