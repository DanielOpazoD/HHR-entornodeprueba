import type { DailyRecord } from '@/types/domain/dailyRecord';
import type {
  ClinicalFillBatchApplyResult,
  ClinicalFillPatchOperation,
} from '../contracts/clinicalFillContracts';
import { callRayenClinicalEnrichmentBatch } from '../bridge/rayenClinicalEnrichmentBatchClient';
import { rebuildClinicalEnrichmentOperations } from '../domain/rebuildClinicalEnrichmentOperations';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { createSyncMutationId } from '@/services/storage/sync/syncMutationIdentity';
import {
  getDailyRecordWriteState,
  runExclusiveDailyRecordWrite,
} from '@/services/repositories/dailyRecordWriteCoordinator';
import { prepareClinicalEnrichmentBatchPayload } from './clinicalEnrichmentBatchPayload';
import {
  classifyRayenSyncError,
  reportRayenSyncWarning,
} from '../observability/rayenSyncDiagnostics';
import {
  assertCommittedResponse,
  coalesceClinicalBatchOperations,
  isClinicalBatchRetryableError,
  isClinicalBatchVersionConflict,
  markClinicalBatchTransportFailure,
  operationLogicalTargetKey,
  readReportedTransactionRetries,
  readServerTransactionRetries,
  resolveClinicalPersistenceScope,
  selectRebuiltBatchOperations,
  withClinicalBatchRetryCount,
  withPersistenceFailureEvidence,
} from '../domain/clinicalEnrichmentBatchExecutionSupport';

const authorityRevision = (record: DailyRecord): unknown =>
  (record as DailyRecord & { meta?: { revision?: unknown } }).meta?.revision;

interface ApplyClinicalEnrichmentBatchInput {
  checkSession?: () => void;
  confirmedBaseRevision?: number;
  record: DailyRecord;
  /** Record that owns the synchronization event when the target is the previous census day. */
  authorityDate?: string;
  runId: string;
  operations: ClinicalFillPatchOperation[];
  /** Revalidates original record-derived values at the write turn and after a version conflict. */
  rebuildOperations?: (record: DailyRecord) => ClinicalFillPatchOperation[];
  /** Must read server authority, without merging pending local projections. */
  refreshRecord: () => Promise<DailyRecord>;
  /**
   * Read after a committed batch. Its value is not returned, but the read itself counts: the
   * day's server read refreshes the Firestore SDK cache with the committed version. It does not
   * write HHR's own local table (`HangaRoaDB.dailyRecords`). Defaults to `refreshRecord`.
   */
  refreshCommittedRecord?: () => Promise<unknown>;
  invoke?: typeof callRayenClinicalEnrichmentBatch;
  createMutationId?: () => string;
}

/** Sends the batch as one authority call, with a server-confirmed base. */
export const applyClinicalEnrichmentBatch = async ({
  checkSession,
  confirmedBaseRevision,
  record,
  authorityDate,
  runId,
  operations,
  rebuildOperations,
  refreshRecord,
  refreshCommittedRecord = refreshRecord,
  invoke = callRayenClinicalEnrichmentBatch,
  createMutationId = createSyncMutationId,
}: ApplyClinicalEnrichmentBatchInput): Promise<ClinicalFillBatchApplyResult> => {
  const session = guardAuthoringSession();
  const check = () => {
    checkSession?.();
    session.check();
  };
  // The callable checks revision AND lastUpdated inside its transaction. A stale receipt
  // is rejected before writing and goes through the same fresh read and rebuild below.
  const useReceipt =
    rebuildOperations &&
    !authorityDate &&
    !record.clinicalDerivedLayout &&
    Number.isSafeInteger(confirmedBaseRevision) &&
    confirmedBaseRevision === authorityRevision(record) &&
    record.rayenSync?.runId === runId &&
    getDailyRecordWriteState(record.date).pendingCount === 0;
  return runExclusiveDailyRecordWrite(
    record.date,
    async () => {
      check();
      const assertCurrentDay = (fresh: DailyRecord) => {
        check();
        if (fresh.date !== record.date) {
          throw new Error('La lectura autoritativa corresponde a otra fecha del censo.');
        }
      };
      let currentRecord: DailyRecord;
      try {
        currentRecord = useReceipt ? record : await refreshRecord();
      } catch (error) {
        check();
        throw markClinicalBatchTransportFailure(error);
      }
      assertCurrentDay(currentRecord);
      const versionChanged =
        currentRecord.lastUpdated !== record.lastUpdated ||
        authorityRevision(currentRecord) !== authorityRevision(record);
      if (versionChanged && !rebuildOperations) {
        throw new Error('El censo cambió y el lote clínico debe reconstruirse antes de guardarlo.');
      }
      const currentOperations = coalesceClinicalBatchOperations(
        rebuildOperations ? rebuildOperations(currentRecord) : operations
      );
      const mutationId = createMutationId();
      const preparePayload = (source: DailyRecord, batchOperations: ClinicalFillPatchOperation[]) =>
        prepareClinicalEnrichmentBatchPayload({
          record: source,
          authorityDate,
          runId,
          operations: batchOperations,
          mutationId,
        });
      let prepared = preparePayload(currentRecord, currentOperations);
      if (!prepared.payload) {
        if (prepared.evidence.requestedFields === 0) {
          return {
            patientWrites: 0,
            historySnapshots: 0,
            batch: prepared.evidence,
          };
        }
        // Over the callable's limit (targets or bytes) nothing is sent: the data stays pending.
        const oneExceedsAlone = currentOperations.some(operation => {
          const single = preparePayload(currentRecord, [operation]);
          return !single.payload && single.evidence.requestedFields > 0;
        });
        throw new Error(
          oneExceedsAlone
            ? 'Una actualización clínica excede por sí sola el límite transaccional.'
            : 'El lote clínico excede una transacción atómica segura; los datos quedaron pendientes.'
        );
      }

      let activePayload = prepared.payload;
      let retries = 0;
      let callableAttempts = 0;
      let transactionRetries: number | null = 0;
      const countRetries = (reported: number | null) => {
        transactionRetries =
          transactionRetries === null || reported === null ? null : transactionRetries + reported;
      };
      const persistence = (scope = resolveClinicalPersistenceScope(activePayload)) =>
        transactionRetries === null
          ? undefined
          : { scope, callableAttempts, clientRetries: retries, transactionRetries };
      const invokeEnforced = async () => {
        const payload = activePayload;
        check();
        callableAttempts += 1;
        let response: Awaited<ReturnType<typeof callRayenClinicalEnrichmentBatch>>;
        try {
          response = await invoke(payload);
          check();
        } catch (error) {
          check();
          countRetries(readServerTransactionRetries(error));
          throw markClinicalBatchTransportFailure(error);
        }
        countRetries(readReportedTransactionRetries(response));
        return { response, batch: assertCommittedResponse(response, payload, prepared.evidence) };
      };
      let checked: Awaited<ReturnType<typeof invokeEnforced>>;
      try {
        try {
          checked = await invokeEnforced();
        } catch (error) {
          check();
          const conflict = isClinicalBatchVersionConflict(error);
          if (!conflict && !isClinicalBatchRetryableError(error)) {
            throw error;
          }
          retries += 1;
          if (conflict) {
            const activeRecord = await refreshRecord();
            assertCurrentDay(activeRecord);
            if (!rebuildOperations) {
              throw error;
            }
            const activeOperations = selectRebuiltBatchOperations(
              rebuildOperations(activeRecord),
              currentOperations
            );
            // A rejected authority check did not consume this identity. Reusing it also preserves
            // idempotency if the first response was lost after a concurrent transaction retry.
            prepared = preparePayload(activeRecord, activeOperations);
            if (!prepared.payload) {
              if (prepared.evidence.requestedFields === 0) {
                const evidence = persistence();
                return {
                  patientWrites: 0,
                  historySnapshots: 0,
                  retries,
                  ...(evidence && { persistence: evidence }),
                  batch: prepared.evidence,
                };
              }
              throw new Error(
                'Los datos clínicos quedaron por recalcular con el censo vigente. Vuelve a sincronizar.'
              );
            }
            activePayload = prepared.payload;
          }
          checked = await invokeEnforced();
        }
      } catch (error) {
        const evidence = persistence();
        throw evidence
          ? withPersistenceFailureEvidence(error, evidence)
          : withClinicalBatchRetryCount(error, retries);
      }

      check();
      const { response, batch } = checked;
      const committed = response.authorityStatus === 'ok';
      const evidence = persistence(response.targetScope);
      try {
        await refreshCommittedRecord();
        check();
      } catch (error) {
        check();
        reportRayenSyncWarning('clinical_batch_local_refresh_deferred', {
          runId,
          batchMode: 'enforced',
          errorKind: classifyRayenSyncError(error),
        });
      }

      return {
        patientWrites: committed ? (response.patientWrites ?? 1) : 0,
        historySnapshots: committed
          ? (response.historySnapshots ?? Number(activePayload.patches.length > 0))
          : 0,
        retries,
        ...(evidence && { persistence: evidence }),
        batch,
      };
    },
    { kind: 'clinical_sync' }
  );
};

type ApplyClinicalFillBatchInput = Omit<
  ApplyClinicalEnrichmentBatchInput,
  'authorityDate' | 'rebuildOperations'
>;

/**
 * Rebuild the clinical batch against the confirmed census. If a field changed in the meantime,
 * its target stays pending even if a later rebuild in this attempt would accept it.
 */
export const applyClinicalFillBatch = async (
  input: ApplyClinicalFillBatchInput
): Promise<ClinicalFillBatchApplyResult> => {
  const excluded = new Map<
    string,
    NonNullable<ClinicalFillBatchApplyResult['excludedTargets']>[number]
  >();
  const result = await applyClinicalEnrichmentBatch({
    ...input,
    rebuildOperations: currentRecord =>
      rebuildClinicalEnrichmentOperations({
        baseRecord: input.record,
        currentRecord,
        operations: input.operations,
        onFieldConflict: (operation, error) =>
          excluded.set(operationLogicalTargetKey(operation), { target: operation.target, error }),
      }),
  });
  return excluded.size > 0 ? { ...result, excludedTargets: [...excluded.values()] } : result;
};
