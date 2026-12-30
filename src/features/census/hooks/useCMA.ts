import { useMemo, useCallback } from 'react';
import { useLatestRef } from '@/hooks/useLatestRef';
import type { ApplyDailyRecordPatch } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { CMAData } from '@/types/domain/movements';
import { capitalizeWords } from '@/utils/stringUtils';
import { formatRut, hasNonRutLetter, isValidRut } from '@/utils/rutUtils';
import { buildClearPatientPatches } from '@/hooks/controllers/bedManagementPatchController';
import { buildAtomicPatientMovementPatch } from '@/features/census/controllers/atomicPatientMovementPatchController';
import {
  buildUndoCmaPatch,
  resolveUndoCmaTargetError,
} from '@/features/census/controllers/cmaUndoPatchUseCase';
import {
  patientMovementBrowserRuntime,
  type PatientMovementRuntime,
} from '@/features/census/controllers/patientMovementRuntimeController';
import { tombstoneMovementById } from '@/domain/movements/movementTombstonePolicy';
import {
  convertCmaToHomeDischargeRecord,
  convertCmaToTransferRecord,
} from '@/features/census/controllers/movementTypeConversionPolicy';
import { buildCmaEpisodeMovementFields } from '@/features/census/controllers/censusCmaController';
import { ensurePatientClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { patientMovementRuntimeLogger } from '@/hooks/hookLoggers';
import { usePatientMovementAudit } from '@/features/census/hooks/usePatientMovementAudit';
import { useMovementReclassificationExecution } from '@/features/census/hooks/useMovementReclassificationExecution';
import {
  buildManualMovementProvenanceSeed,
  buildMovementProvenance,
} from '@/application/census/movementProvenancePolicy';

const logCmaPersistenceFailure = (action: string, error: unknown): void => {
  patientMovementRuntimeLogger.warn(`CMA ${action} persistence failed`, error);
};

const logCmaAuditFailure = (action: string, error: unknown): void => {
  patientMovementRuntimeLogger.warn(`CMA ${action} audit failed`, error);
};

/**
 * Normalize CMA patient data fields
 */
const normalizePatientData = (data: Partial<CMAData>): Partial<CMAData> => {
  const normalized = { ...data };

  // Capitalize patient name
  if (normalized.patientName && typeof normalized.patientName === 'string') {
    normalized.patientName = capitalizeWords(normalized.patientName.trim());
  }

  // Format RUT (if not passport)
  if (normalized.rut && typeof normalized.rut === 'string') {
    const trimmedRut = normalized.rut.trim();
    if (!hasNonRutLetter(trimmedRut)) {
      const formatted = formatRut(trimmedRut);
      if (isValidRut(formatted)) {
        normalized.rut = formatted;
      }
    }
  }

  return normalized;
};

export const useCMA = (
  record: DailyRecord | null,
  patchRecord: ApplyDailyRecordPatch,
  runtime: PatientMovementRuntime = patientMovementBrowserRuntime
) => {
  const recordRef = useLatestRef(record);
  const { logDischargeDiagnosisChange, logDischargeReclassification, actor } =
    usePatientMovementAudit();
  const executeReclassification = useMovementReclassificationExecution({
    recordRef,
    actor,
    patchRecord,
    audit: logDischargeReclassification,
    onAuditError: logCmaAuditFailure,
    onPersistenceError: logCmaPersistenceFailure,
  });

  const addCMA = useCallback(
    (data: Omit<CMAData, 'id' | 'timestamp'>): Promise<boolean> => {
      const currentRecord = recordRef.current;
      if (!currentRecord) return Promise.resolve(false);

      // Normalize data before saving
      const normalizedData = normalizePatientData(data);
      const sourceBedId =
        data.originalBedId && currentRecord.beds?.[data.originalBedId] ? data.originalBedId : null;
      const sourcePatient = sourceBedId ? currentRecord.beds[sourceBedId] : undefined;
      const sourcePatientWithEpisodeId = sourcePatient
        ? ensurePatientClinicalEpisodeId(sourcePatient)
        : null;

      const id = crypto.randomUUID();
      const provenance = buildManualMovementProvenanceSeed(actor);
      const newEntry: CMAData = {
        ...data,
        ...normalizedData,
        ...buildCmaEpisodeMovementFields(normalizedData, sourcePatientWithEpisodeId),
        id,
        timestamp: new Date().toISOString(),
        movementProvenance: buildMovementProvenance({ movementId: id, ...provenance }),
      };

      const updatedCma = [...(currentRecord.cma || []), newEntry];
      const updatedRecord = {
        ...currentRecord,
        cma: updatedCma,
      };

      if (sourceBedId) {
        const clearPatch = buildClearPatientPatches(currentRecord, sourceBedId);
        updatedRecord.beds = {
          ...currentRecord.beds,
          [sourceBedId]: clearPatch[`beds.${sourceBedId}`] as DailyRecord['beds'][string],
        };
      }

      return Promise.resolve(
        patchRecord(
          buildAtomicPatientMovementPatch({
            updatedRecord,
            movementKey: 'cma',
            sourceBedIds: sourceBedId ? [sourceBedId] : [],
          })
        )
      )
        .then(() => true)
        .catch(error => {
          logCmaPersistenceFailure('create', error);
          return false;
        });
    },
    [recordRef, actor, patchRecord]
  );

  const deleteCMA = useCallback(
    (id: string): Promise<boolean> => {
      const currentRecord = recordRef.current;
      if (!currentRecord) return Promise.resolve(false);
      const currentList = currentRecord.cma || [];
      return Promise.resolve(
        patchRecord({
          cma: tombstoneMovementById(currentList, id),
        })
      )
        .then(() => true)
        .catch(error => {
          logCmaPersistenceFailure('delete', error);
          return false;
        });
    },
    [recordRef, patchRecord]
  );

  const updateCMA = useCallback(
    (id: string, updates: Partial<CMAData>) => {
      const currentRecord = recordRef.current;
      if (!currentRecord) return;

      // Normalize data before saving
      const normalizedUpdates = normalizePatientData(updates);

      const currentList = currentRecord.cma || [];
      const previous = currentList.find(item => item.id === id);
      const movementDateChanged =
        normalizedUpdates.movementDate !== undefined &&
        normalizedUpdates.movementDate.trim() !== (previous?.movementDate || '').trim();
      const updatesWithSource: Partial<CMAData> = movementDateChanged
        ? { ...normalizedUpdates, movementDateSource: 'manual' }
        : normalizedUpdates;
      void Promise.resolve(
        patchRecord({
          cma: currentList.map(item => (item.id === id ? { ...item, ...updatesWithSource } : item)),
        })
      )
        .then(() => {
          if (
            previous &&
            normalizedUpdates.diagnosis !== undefined &&
            previous.diagnosis !== normalizedUpdates.diagnosis
          ) {
            try {
              logDischargeDiagnosisChange(
                {
                  movementId: previous.id,
                  entityType: 'discharge',
                  patientName: previous.patientName,
                  rut: previous.rut,
                  movementLabel: 'CMA',
                  previousDiagnosis: previous.diagnosis,
                  nextDiagnosis: normalizedUpdates.diagnosis,
                  clinicalEpisodeId: previous.clinicalEpisodeId,
                },
                currentRecord.date
              );
            } catch (error) {
              logCmaAuditFailure('diagnosis_change', error);
            }
          }
        })
        .catch(error => {
          logCmaPersistenceFailure('update', error);
        });
    },
    [recordRef, logDischargeDiagnosisChange, patchRecord]
  );

  const undoCMA = useCallback(
    (item: CMAData) => {
      const currentRecord = recordRef.current;
      if (!currentRecord) return;

      const targetError = resolveUndoCmaTargetError(currentRecord, item);
      if (targetError) {
        runtime.alert(targetError.message);
        return;
      }

      const patch = buildUndoCmaPatch(currentRecord, item);
      if (!patch) return;

      void Promise.resolve(patchRecord(patch as DailyRecordPatch)).catch(error => {
        logCmaPersistenceFailure('undo', error);
      });
    },
    [recordRef, patchRecord, runtime]
  );

  const convertCmaToHomeDischarge = useCallback(
    (id: string) =>
      executeReclassification(id, convertCmaToHomeDischargeRecord, 'convert_to_discharge'),
    [executeReclassification]
  );
  const convertCmaToTransfer = useCallback(
    (id: string) => executeReclassification(id, convertCmaToTransferRecord, 'convert_to_transfer'),
    [executeReclassification]
  );

  return useMemo(
    () => ({
      addCMA,
      deleteCMA,
      updateCMA,
      undoCMA,
      convertCmaToHomeDischarge,
      convertCmaToTransfer,
    }),
    [addCMA, deleteCMA, updateCMA, undoCMA, convertCmaToHomeDischarge, convertCmaToTransfer]
  );
};
