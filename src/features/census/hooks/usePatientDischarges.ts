import { useMemo, useCallback } from 'react';
import type {
  ApplyDailyRecordPatch,
  PersistDailyRecord,
} from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { BEDS } from '@/constants/beds';
import { resolveAddDischargeMovement } from '@/features/census/controllers/patientMovementCreationController';
import {
  resolveDeleteDischargeMovement,
  resolveUpdateDischargeMovement,
} from '@/features/census/controllers/patientMovementMutationController';
import { resolveApplyUndoDischargeRecord } from '@/features/census/controllers/patientMovementUndoMutationController';
import {
  patientMovementBrowserRuntime,
  type PatientMovementRuntime,
} from '@/features/census/controllers/patientMovementRuntimeController';
import {
  selectDischargeUndoMovement,
  selectMovementUndoAuditMetadata,
} from '@/features/census/controllers/patientMovementSelectionController';
import {
  convertDischargeToCmaRecord,
  convertDischargeToTransferRecord,
} from '@/features/census/controllers/movementTypeConversionPolicy';
import { usePatientMovementExecutors } from './usePatientMovementExecutors';
import { usePatientMovementAudit } from '@/features/census/hooks/usePatientMovementAudit';
import { useMovementReclassificationExecution } from '@/features/census/hooks/useMovementReclassificationExecution';
import { patientMovementRuntimeLogger } from '@/hooks/hookLoggers';
import { buildManualMovementProvenanceSeed } from '@/application/census/movementProvenancePolicy';
import type {
  AddDischargeAction,
  ConvertDischargeToCmaAction,
  ConvertDischargeToTransferAction,
  DeleteDischargeAction,
  DischargeMovementActions,
  UndoDischargeAction,
  UpdateDischargeAction,
} from '@/types/movements';

const logDischargePersistenceFailure = (action: string, error: unknown): void => {
  patientMovementRuntimeLogger.warn(`Discharge ${action} persistence failed`, error);
};

const logDischargeAuditFailure = (action: string, error: unknown): void => {
  patientMovementRuntimeLogger.warn(`Discharge ${action} audit failed`, error);
};

export const usePatientDischarges = (
  record: DailyRecord | null,
  saveAndUpdate: PersistDailyRecord,
  runtime: PatientMovementRuntime = patientMovementBrowserRuntime,
  patchRecord?: ApplyDailyRecordPatch
): DischargeMovementActions => {
  const { recordRef, executeMovementCreation, executeMovementMutation, executeMovementUndo } =
    usePatientMovementExecutors('discharges', record, runtime, saveAndUpdate, patchRecord);
  const {
    logDischargeEntries,
    logDischargeDiagnosisChange,
    logDischargeReclassification,
    logDischargeUndoEntry,
    actor,
  } = usePatientMovementAudit();
  const executeReclassification = useMovementReclassificationExecution({
    recordRef,
    actor,
    patchRecord,
    saveAndUpdate,
    audit: logDischargeReclassification,
    onAuditError: logDischargeAuditFailure,
    onPersistenceError: logDischargePersistenceFailure,
  });

  const addDischarge: AddDischargeAction = useCallback(
    (bedId, payload) => {
      const currentRecord = recordRef.current;
      if (!currentRecord) return Promise.resolve(false);
      const resolution = resolveAddDischargeMovement({
        record: currentRecord,
        bedId,
        payload,
        bedsCatalog: BEDS,
        createEmptyPatient,
        provenance: buildManualMovementProvenanceSeed(actor),
      });
      return executeMovementCreation({
        kind: 'discharge',
        bedId,
        resolution,
        baseRecord: currentRecord,
        onSuccess: value => {
          logDischargeEntries(value.auditEntries, currentRecord.date);
        },
      })
        .then(() => true)
        .catch(error => {
          logDischargePersistenceFailure('create', error);
          return false;
        });
    },
    [actor, executeMovementCreation, logDischargeEntries, recordRef]
  );

  const updateDischarge: UpdateDischargeAction = useCallback(
    (id, status, dischargeType, dischargeTypeOther, time, movementDate, ieehData, diagnosis) => {
      const currentRecord = recordRef.current;
      if (!currentRecord) return Promise.resolve(false);
      const previous = currentRecord.discharges.find(discharge => discharge.id === id);
      return executeMovementMutation(recordToMutate =>
        resolveUpdateDischargeMovement({
          record: recordToMutate,
          id,
          status,
          dischargeType,
          dischargeTypeOther,
          time,
          movementDate,
          ieehData,
          diagnosis,
        })
      )
        .then(() => {
          if (previous && diagnosis !== undefined && previous.diagnosis !== diagnosis) {
            try {
              logDischargeDiagnosisChange(
                {
                  movementId: previous.id,
                  entityType: 'discharge',
                  patientName: previous.patientName,
                  rut: previous.rut,
                  movementLabel: 'Alta',
                  previousDiagnosis: previous.diagnosis,
                  nextDiagnosis: diagnosis,
                  clinicalEpisodeId: previous.clinicalEpisodeId,
                },
                currentRecord.date
              );
            } catch (error) {
              logDischargeAuditFailure('diagnosis_change', error);
            }
          }
          return true;
        })
        .catch(error => {
          logDischargePersistenceFailure('update', error);
          return false;
        });
    },
    [executeMovementMutation, logDischargeDiagnosisChange, recordRef]
  );

  const deleteDischarge: DeleteDischargeAction = useCallback(
    id =>
      executeMovementMutation(recordToMutate =>
        resolveDeleteDischargeMovement({
          record: recordToMutate,
          id,
        })
      )
        .then(() => true)
        .catch(error => {
          logDischargePersistenceFailure('delete', error);
          return false;
        }),
    [executeMovementMutation]
  );

  const undoDischarge: UndoDischargeAction = useCallback(
    id => {
      const currentRecord = recordRef.current;
      if (!currentRecord) return Promise.resolve(false);
      const discharge = selectDischargeUndoMovement(currentRecord, id);
      return executeMovementUndo({
        kind: 'discharge',
        movement: discharge,
        record: currentRecord,
        onSuccess: ({ movement, updatedBed }) => {
          const audit = selectMovementUndoAuditMetadata(movement, updatedBed);
          logDischargeUndoEntry(
            {
              dischargeId: movement.id,
              bedId: movement.bedId,
              patientName: audit.patientName,
              rut: audit.rut,
            },
            currentRecord.date
          );
        },
        applyUndoRecord: ({ record: recordToMutate, movementId, bedId, updatedBed }) =>
          resolveApplyUndoDischargeRecord({
            record: recordToMutate,
            dischargeId: movementId,
            bedId,
            updatedBed,
          }),
      }).catch(error => {
        logDischargePersistenceFailure('undo', error);
        return false;
      });
    },
    [executeMovementUndo, logDischargeUndoEntry, recordRef]
  );

  const convertDischargeToCma: ConvertDischargeToCmaAction = useCallback(
    (id: string) => executeReclassification(id, convertDischargeToCmaRecord, 'convert_to_cma'),
    [executeReclassification]
  );
  const convertDischargeToTransfer: ConvertDischargeToTransferAction = useCallback(
    (id: string) =>
      executeReclassification(id, convertDischargeToTransferRecord, 'convert_to_transfer'),
    [executeReclassification]
  );

  return useMemo(
    () => ({
      addDischarge,
      updateDischarge,
      deleteDischarge,
      undoDischarge,
      convertDischargeToCma,
      convertDischargeToTransfer,
    }),
    [
      addDischarge,
      updateDischarge,
      deleteDischarge,
      undoDischarge,
      convertDischargeToCma,
      convertDischargeToTransfer,
    ]
  );
};
