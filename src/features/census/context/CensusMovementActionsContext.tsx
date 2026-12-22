import React, { createContext, useContext, useMemo } from 'react';
import type { DailyRecordMovementActions } from '@/context/dailyRecordContextContracts';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { useDailyRecordPersistenceActions } from '@/context/useDailyRecordScopedActions';
import { useOptionalUI } from '@/context/UIContext';
import {
  patientMovementBrowserRuntime,
  type PatientMovementRuntime,
} from '@/features/census/controllers/patientMovementRuntimeController';
import { usePatientDischarges } from '@/features/census/hooks/usePatientDischarges';
import { usePatientTransfers } from '@/features/census/hooks/usePatientTransfers';
import { useCMA } from '@/features/census/hooks/useCMA';

export const CensusMovementActionsContext = createContext<DailyRecordMovementActions | undefined>(
  undefined
);

/**
 * Composes discharge, transfer and CMA mutations inside the lazy census route instead of the
 * global authenticated shell. Each hook stores `record` in a ref, so the provided value keeps
 * referential stability across unrelated daily-record edits.
 */
export const CensusMovementActionsProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const record = useDailyRecordRecord();
  const { saveAndUpdate, patchRecord } = useDailyRecordPersistenceActions();
  const ui = useOptionalUI();
  const movementRuntime = useMemo<PatientMovementRuntime>(
    () =>
      ui
        ? {
            alert: message => {
              ui.warning('No se pudo deshacer el movimiento', message);
            },
            warn: message => {
              patientMovementBrowserRuntime.warn?.(message);
              ui.warning('No se pudo registrar el movimiento', message);
            },
          }
        : patientMovementBrowserRuntime,
    [ui]
  );
  const dischargeManagement = usePatientDischarges(
    record,
    saveAndUpdate,
    movementRuntime,
    patchRecord
  );
  const transferManagement = usePatientTransfers(
    record,
    saveAndUpdate,
    movementRuntime,
    patchRecord
  );
  const cmaManagement = useCMA(record, patchRecord, movementRuntime);

  const value = useMemo<DailyRecordMovementActions>(
    () => ({
      addDischarge: dischargeManagement.addDischarge,
      updateDischarge: dischargeManagement.updateDischarge,
      deleteDischarge: dischargeManagement.deleteDischarge,
      undoDischarge: dischargeManagement.undoDischarge,
      convertDischargeToCma: dischargeManagement.convertDischargeToCma,
      convertDischargeToTransfer: dischargeManagement.convertDischargeToTransfer,
      addTransfer: transferManagement.addTransfer,
      updateTransfer: transferManagement.updateTransfer,
      deleteTransfer: transferManagement.deleteTransfer,
      undoTransfer: transferManagement.undoTransfer,
      convertTransferToHomeDischarge: transferManagement.convertTransferToHomeDischarge,
      convertTransferToCma: transferManagement.convertTransferToCma,
      addCMA: cmaManagement.addCMA,
      deleteCMA: cmaManagement.deleteCMA,
      updateCMA: cmaManagement.updateCMA,
      undoCMA: cmaManagement.undoCMA,
      convertCmaToHomeDischarge: cmaManagement.convertCmaToHomeDischarge,
      convertCmaToTransfer: cmaManagement.convertCmaToTransfer,
    }),
    [cmaManagement, dischargeManagement, transferManagement]
  );

  return (
    <CensusMovementActionsContext.Provider value={value}>
      {children}
    </CensusMovementActionsContext.Provider>
  );
};

export const useCensusMovementActions = (): DailyRecordMovementActions => {
  const context = useContext(CensusMovementActionsContext);
  if (!context) {
    throw new Error('useCensusMovementActions must be used within a CensusMovementActionsProvider');
  }
  return context;
};
