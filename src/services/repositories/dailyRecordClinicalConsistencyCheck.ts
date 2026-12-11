import type { DailyRecord } from '@/types/domain/dailyRecord';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import { normalizeMovementBedConsistency } from '@/services/repositories/clinicalMovementBedConsistencyPolicy';
import { evaluateDailyRecordClinicalAuthorityCore } from '@/services/repositories/dailyRecordClinicalAuthorityCore';

export type DailyRecordClinicalConsistencyPhase =
  'read_publish' | 'sync_publish' | 'local_hydration' | 'persistence';

export type DailyRecordClinicalConsistencyViolationType =
  'bed_discharge_violation' | 'duplicate_active_patient';

export interface DailyRecordClinicalConsistencyViolation {
  type: DailyRecordClinicalConsistencyViolationType;
  path: string;
  bedId?: string;
  message: string;
  repaired: boolean;
}

export interface DailyRecordClinicalConsistencyContext {
  date: string;
  phase: DailyRecordClinicalConsistencyPhase;
}

export interface DailyRecordClinicalConsistencyResult extends DailyRecordClinicalConsistencyContext {
  record: DailyRecord;
  status: 'ok' | 'repaired' | 'blocked';
  violations: DailyRecordClinicalConsistencyViolation[];
  repairedPaths: string[];
}

const collectDuplicateActivePatientViolations = (
  record: DailyRecord
): DailyRecordClinicalConsistencyViolation[] =>
  evaluateDailyRecordClinicalAuthorityCore(record)
    .violations.filter(violation => violation.type === 'duplicate_active_episode')
    .map(violation => ({
      type: 'duplicate_active_patient',
      path: violation.path,
      bedId: violation.bedId,
      message: violation.message,
      repaired: false,
    }));

export const applyDailyRecordClinicalConsistencyCheck = (
  record: DailyRecord,
  context: DailyRecordClinicalConsistencyContext
): DailyRecordClinicalConsistencyResult => {
  const movementConsistency = normalizeMovementBedConsistency(record);
  const repairedPaths = Object.keys(movementConsistency.patches);
  const movementViolations = repairedPaths.map(path => ({
    type: 'bed_discharge_violation' as const,
    path,
    bedId: path.split('.')[1],
    message: 'Movimiento confirmado contradice la ocupacion activa de cama.',
    repaired: true,
  }));
  const duplicateViolations = collectDuplicateActivePatientViolations(movementConsistency.record);
  const violations = [...movementViolations, ...duplicateViolations];

  return {
    ...context,
    record: movementConsistency.record,
    status:
      violations.length === 0 ? 'ok' : duplicateViolations.length > 0 ? 'blocked' : 'repaired',
    violations,
    repairedPaths,
  };
};

export const recordClinicalConsistencyTelemetry = (
  result: DailyRecordClinicalConsistencyResult
): void => {
  if (result.violations.length === 0) {
    return;
  }

  recordOperationalTelemetry({
    category: 'sync',
    operation: 'daily_record_clinical_consistency',
    status: result.status === 'blocked' ? 'failed' : 'degraded',
    runtimeState: result.status === 'blocked' ? 'blocked' : 'recoverable',
    issues: result.violations.map(violation => violation.message),
    context: {
      date: result.date,
      phase: result.phase,
      violationTypes: Array.from(new Set(result.violations.map(violation => violation.type))),
      violationPaths: result.violations.map(violation => violation.path),
      repairedPaths: result.repairedPaths,
    },
  });
};
