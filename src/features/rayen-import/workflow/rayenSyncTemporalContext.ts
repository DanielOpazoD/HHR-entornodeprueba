import type { DailyRecord } from '@/types/domain/dailyRecord';
import { raceWithTimeout } from './raceWithTimeout';
import { resolveCensusSyncTarget, type CensusSyncTarget } from '@/shared/census/censusSyncTarget';
import {
  HISTORICAL_SYNC_UNSUPPORTED_MESSAGE,
  resolveSyncReportRequest,
  toIsoReportDate,
} from './reportDateHelpers';
import type { RayenImportPolicy } from '../settings/rayenImportSettings';
import { RAYEN_SYNC_TIME_ZONE, type RayenSyncExecutionContext } from './rayenSyncExecutionState';

export interface PreparedRayenSyncContext {
  runId: string;
  record: DailyRecord;
  selectedDate: string;
  target: CensusSyncTarget;
  range: { dateStart: string; dateEnd: string };
  preparedAt: string;
}

export type RayenSyncTemporalValidation =
  | { valid: true; completedTarget: CensusSyncTarget }
  | {
      valid: false;
      reason: 'unsupported' | 'clinical_day_changed';
      completedTarget: CensusSyncTarget;
    };

interface PrepareRayenSyncTemporalContextInput {
  displayedRecord: DailyRecord;
  runId: string;
  loadFreshRecord: (date: string) => Promise<DailyRecord>;
  now?: () => Date;
  loadTimeoutMs?: number;
}

/**
 * La lectura fresca corre ANTES de que exista el vigilante de 75 s del bundle
 * (etapa preparing_context). Sin techo propio, un backend inalcanzable dejaba
 * la sincronización pegada en «Preparando el contexto del censo» y el candado
 * tomado hasta recargar la página.
 */
export const RAYEN_SYNC_CONTEXT_LOAD_TIMEOUT_MS = 30_000;

const CONTEXT_LOAD_TIMEOUT_MESSAGE =
  'La versión vigente del censo todavía no se leyó para preparar la sincronización. Revisa la conexión y vuelve a intentar.';

/**
 * Freezes the selected census day and its freshest persisted state before requesting Rayen.
 * The complete run must plan and persist against this context, even when synchronizing D-1.
 */
export const prepareRayenSyncTemporalContext = async ({
  displayedRecord,
  runId,
  loadFreshRecord,
  now = () => new Date(),
  loadTimeoutMs = RAYEN_SYNC_CONTEXT_LOAD_TIMEOUT_MS,
}: PrepareRayenSyncTemporalContextInput): Promise<PreparedRayenSyncContext> => {
  const selectedDate = toIsoReportDate(displayedRecord);
  resolveSyncReportRequest(displayedRecord, now());
  const record = await raceWithTimeout(
    loadFreshRecord(selectedDate),
    loadTimeoutMs,
    () => new Error(CONTEXT_LOAD_TIMEOUT_MESSAGE)
  );
  if (toIsoReportDate(record) !== selectedDate) {
    throw new Error('La versión vigente no corresponde al día de censo seleccionado.');
  }

  const preparedAt = now();
  const request = resolveSyncReportRequest(record, preparedAt);
  return {
    runId,
    record,
    selectedDate,
    target: request.target,
    range: request.range,
    preparedAt: preparedAt.toISOString(),
  };
};

/** Completes the immutable execution context once the extension request id is known. */
export const createRayenSyncExecutionContext = (
  prepared: PreparedRayenSyncContext,
  requestId: string,
  policy: RayenImportPolicy
): RayenSyncExecutionContext => {
  if (prepared.target.kind === 'historical') {
    throw new Error(HISTORICAL_SYNC_UNSUPPORTED_MESSAGE);
  }
  if (prepared.target.kind !== 'current' || prepared.target.lookbackDays === null) {
    throw new Error('Selecciona una fecha de censo válida para el día actual.');
  }
  return {
    runId: prepared.runId,
    requestId,
    selectedDate: prepared.selectedDate,
    clinicalDay: prepared.target.clinicalDay,
    timeZone: RAYEN_SYNC_TIME_ZONE,
    target: 'current',
    lookbackDays: prepared.target.lookbackDays,
    baseRevision: prepared.record.lastUpdated,
    policy: Object.freeze({ ...policy }),
    policyRevision: policy.revision,
    queryRange: Object.freeze({ ...prepared.range }),
    preparedAt: prepared.preparedAt,
  };
};

/**
 * Confirms that a capture still belongs to the clinical day frozen at its start.
 * A run crossing the nursing handoff must be restarted so its evidence never mixes two shifts.
 */
export const validatePreparedRayenSyncContextAtCompletion = (
  context: PreparedRayenSyncContext,
  now: Date = new Date()
): RayenSyncTemporalValidation => {
  const completedTarget = resolveCensusSyncTarget(toIsoReportDate(context.record), now);
  if (context.target.kind !== 'current' || completedTarget.kind === 'unsupported') {
    return { valid: false, reason: 'unsupported', completedTarget };
  }
  if (completedTarget.clinicalDay !== context.target.clinicalDay) {
    return { valid: false, reason: 'clinical_day_changed', completedTarget };
  }
  if (completedTarget.kind !== 'current') {
    return { valid: false, reason: 'unsupported', completedTarget };
  }
  return { valid: true, completedTarget };
};
