/**
 * Daily record lifecycle use-cases (initialization and fail-closed deletion).
 *
 * Deleting a daily census record removes clinical data, so it is audited and **fails closed**: the
 * DAILY_RECORD_DELETED audit is written FIRST, and only if it succeeds is the record deleted — an
 * anonymous actor or a failed audit write aborts before any deletion (no unaudited clinical-record
 * delete, Ley 20.584).
 *
 * Residual: if the audit succeeds but the delete then fails, a "phantom" audit (deletion recorded
 * but not performed) can result. That is the accepted trade-off vs. an unaudited deletion — the
 * same posture as executeDeletePrescription. See CLINICAL_MUTATION_AUDIT_POLICY in
 * src/tests/build/clinicalMutationAuditPolicyScript.test.ts.
 */
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  loadExecuteWriteAuditEvent,
  type WriteAuditEvent,
} from '@/application/audit/writeAuditEventUseCaseLoader';
import {
  createApplicationDegraded,
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import type { DailyRecordInitializationResult } from '@/services/repositories/dailyRecordRepositoryInitializationService';
import {
  defaultDailyRecordReadPort,
  type DailyRecordReadPort,
} from '@/application/ports/dailyRecordPort';
import { markChunkLoadUpdateSuspected } from '@/shared/runtime/appBuildUpdateSignal';
import { isChunkLoadError } from '@/utils/chunkLoadError';

export interface DeleteDailyRecordInput {
  date: string;
  /** Verified actor performing the deletion. Required: a fail-closed delete must not synthesize one. */
  deletedBy: string;
  /** Performs the actual cross-store deletion (injected so the use-case stays port-agnostic). */
  deleteRecord: (date: string) => Promise<void>;
}

export interface DeleteDailyRecordDeps {
  writeAuditEvent?: WriteAuditEvent;
}

export const executeDeleteDailyRecord = async (
  input: DeleteDailyRecordInput,
  deps: DeleteDailyRecordDeps = {}
): Promise<ApplicationOutcome<null>> => {
  const writeAuditEvent = deps.writeAuditEvent || (await loadExecuteWriteAuditEvent());

  const auditOutcome = await writeAuditEvent({
    userId: input.deletedBy,
    action: 'DAILY_RECORD_DELETED',
    entityType: 'dailyRecord',
    entityId: input.date,
    recordDate: input.date,
    details: { date: input.date },
  });
  if (auditOutcome.status === 'failed') {
    return auditOutcome;
  }

  try {
    await input.deleteRecord(input.date);
    return createApplicationSuccess(null);
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message:
          error instanceof Error ? error.message : 'No se pudo eliminar el registro del día.',
      },
    ]);
  }
};

export interface InitializeDailyRecordInput {
  date: string;
  copyFromDate?: string;
  repository?: Pick<DailyRecordReadPort, 'initializeDay'>;
}

export interface InitializeDailyRecordOutput {
  record: DailyRecord | null;
  initialization: DailyRecordInitializationResult | null;
}

const mapInitializationOutcome = (
  result: DailyRecordInitializationResult
): ApplicationOutcome<InitializeDailyRecordOutput> => {
  const data = {
    record: result.record,
    initialization: result,
  };

  if (result.outcome === 'repaired') {
    return createApplicationDegraded(data, [
      {
        kind: 'conflict',
        message: 'El día fue inicializado con reparación de compatibilidad heredada.',
        code: result.sourceCompatibilityIntensity,
      },
    ]);
  }

  return createApplicationSuccess(data);
};

const normalizeInitializationResult = (
  result: DailyRecordInitializationResult | DailyRecord
): DailyRecordInitializationResult => {
  if (result && typeof result === 'object' && 'record' in result && 'outcome' in result) {
    return result as DailyRecordInitializationResult;
  }

  const record = result as DailyRecord;
  return {
    outcome: 'clean',
    record,
    sourceDate: undefined,
    sourceCompatibilityIntensity: 'none',
    sourceMigrationRulesApplied: [],
  };
};

export const executeInitializeDailyRecord = async (
  input: InitializeDailyRecordInput
): Promise<ApplicationOutcome<InitializeDailyRecordOutput>> => {
  const repository = input.repository || defaultDailyRecordReadPort;
  try {
    const initialization = normalizeInitializationResult(
      (await repository.initializeDay(input.date, input.copyFromDate)) as
        DailyRecordInitializationResult | DailyRecord
    );
    return mapInitializationOutcome(initialization);
  } catch (error) {
    if (isChunkLoadError(error)) {
      markChunkLoadUpdateSuspected();
      return createApplicationFailed<InitializeDailyRecordOutput>(
        {
          record: null,
          initialization: null,
        },
        [
          {
            kind: 'unknown',
            message: error instanceof Error ? error.message : 'No se pudo inicializar el día.',
            userSafeMessage:
              'Hay una nueva versión disponible. Actualiza la aplicación e intenta nuevamente.',
          },
        ]
      );
    }
    return createApplicationFailed<InitializeDailyRecordOutput>(
      {
        record: null,
        initialization: null,
      },
      [
        {
          kind: 'unknown',
          message: error instanceof Error ? error.message : 'No se pudo inicializar el día.',
        },
      ]
    );
  }
};
