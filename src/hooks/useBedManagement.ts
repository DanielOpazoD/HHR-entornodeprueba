import type { UpcRoundEvaluation } from '@/domain/upc/upcContracts';
import type { PatientData } from '@/types/domain/patient';

import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ApplyDailyRecordPatch } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';

import { PatientFieldValue } from '@/types/valueTypes';
import { usePatientValidation } from './usePatientValidation';
import { useBedAudit } from './useBedAudit';
import type { BedAction } from '@/hooks/contracts/bedManagementActionContracts';
import { executeBedManagementAction } from '@/hooks/controllers/bedManagementDispatchController';
import type { StaleDayEditGuard } from '@/hooks/useStaleDayEditGuard';
import type { ConfirmedBedOccupantIdentity } from '@/types/domain/intentionalBedClear';

export interface BedManagementActions {
  confirmUpcRound: (evaluations: readonly UpcRoundEvaluation[]) => Promise<boolean>;
  updatePatient: (bedId: string, field: keyof PatientData, value: PatientFieldValue) => void;
  updatePatientMultiple: (bedId: string, fields: Partial<PatientData>) => Promise<boolean>;
  updateClinicalCrib: (
    bedId: string,
    field: keyof PatientData | 'create' | 'remove',
    value?: PatientFieldValue,
    confirmedLastUpdated?: string,
    confirmedOccupant?: ConfirmedBedOccupantIdentity
  ) => void | Promise<boolean>;
  updateClinicalCribMultiple: (bedId: string, fields: Partial<PatientData>) => Promise<boolean>;
  clearPatient: (
    bedId: string,
    confirmedLastUpdated?: string,
    confirmedOccupant?: ConfirmedBedOccupantIdentity,
    confirmedAssociatedCrib?: ConfirmedBedOccupantIdentity | null
  ) => Promise<boolean>;
  clearAllBeds: () => void;
  moveOrCopyPatient: (type: 'move' | 'copy', sourceBedId: string, targetBedId: string) => void;
  toggleBlockBed: (bedId: string, reason?: string) => void;
  updateBlockedReason: (bedId: string, reason: string) => void;
  toggleBedType: (bedId: string) => void;
}

type BedManagementDispatch = (action: BedAction) => void;
type BedManagementAsyncDispatch = (action: BedAction) => Promise<boolean>;

export const createBedManagementActions = (
  dispatch: BedManagementDispatch,
  dispatchAndWait?: BedManagementAsyncDispatch
): BedManagementActions => {
  const dispatchMultiple = (
    type: 'UPDATE_PATIENT_MULTIPLE' | 'UPDATE_CLINICAL_CRIB_MULTIPLE',
    bedId: string,
    fields: Partial<PatientData>
  ): Promise<boolean> => {
    const action: BedAction = { type, bedId, fields };
    if (dispatchAndWait) return dispatchAndWait(action);
    // A signed evaluation must not start if its confirmation cannot be awaited.
    if (fields.upcChecklist?.evaluatedForDate) return Promise.resolve(false);
    dispatch(action);
    return Promise.resolve(false);
  };

  return {
    confirmUpcRound: evaluations =>
      dispatchAndWait?.({ type: 'CONFIRM_UPC_ROUND', evaluations }) ?? Promise.resolve(false),
    updatePatient: (bedId, field, value) =>
      dispatch({ type: 'UPDATE_PATIENT', bedId, field, value }),
    updatePatientMultiple: (bedId, fields) =>
      dispatchMultiple('UPDATE_PATIENT_MULTIPLE', bedId, fields),
    updateClinicalCrib: (bedId, field, value, confirmedLastUpdated, confirmedOccupant) => {
      if (field === 'create') {
        dispatch({ type: 'CREATE_CLINICAL_CRIB', bedId });
        return;
      }
      if (field === 'remove') {
        const action: BedAction = {
          type: 'REMOVE_CLINICAL_CRIB',
          bedId,
          ...(confirmedLastUpdated ? { confirmedLastUpdated } : {}),
          ...(confirmedOccupant ? { confirmedOccupant } : {}),
        };
        if (dispatchAndWait) return dispatchAndWait(action);
        dispatch(action);
        return;
      }
      dispatch({ type: 'UPDATE_CLINICAL_CRIB', bedId, field, value: value! });
      return undefined;
    },
    updateClinicalCribMultiple: (bedId, fields) =>
      dispatchMultiple('UPDATE_CLINICAL_CRIB_MULTIPLE', bedId, fields),
    clearPatient: (
      bedId,
      confirmedLastUpdated,
      confirmedOccupant,
      confirmedAssociatedCrib
    ): Promise<boolean> => {
      if (!dispatchAndWait) return Promise.resolve(false);
      return dispatchAndWait({
        type: 'CLEAR_PATIENT',
        bedId,
        ...(confirmedLastUpdated ? { confirmedLastUpdated } : {}),
        ...(confirmedOccupant ? { confirmedOccupant } : {}),
        ...(confirmedAssociatedCrib !== undefined ? { confirmedAssociatedCrib } : {}),
      });
    },
    clearAllBeds: () => dispatch({ type: 'CLEAR_ALL_BEDS' }),
    moveOrCopyPatient: (type, sourceBedId, targetBedId) =>
      dispatch({
        type: type === 'move' ? 'MOVE_PATIENT' : 'COPY_PATIENT',
        sourceBedId,
        targetBedId,
      }),
    toggleBlockBed: (bedId, reason) => dispatch({ type: 'TOGGLE_BLOCK_BED', bedId, reason }),
    updateBlockedReason: (bedId, reason) =>
      dispatch({ type: 'UPDATE_BLOCKED_REASON', bedId, reason }),
    toggleBedType: bedId => dispatch({ type: 'TOGGLE_BED_TYPE', bedId }),
  };
};

const useMemoizedBedManagementActions = (
  dispatch: BedManagementDispatch,
  dispatchAndWait: BedManagementAsyncDispatch
): BedManagementActions =>
  useMemo(() => createBedManagementActions(dispatch, dispatchAndWait), [dispatch, dispatchAndWait]);

export const useBedManagement = (
  record: DailyRecord | null,
  patchRecord: ApplyDailyRecordPatch,
  // Injected from a layer that has the UI + audit providers (the authenticated
  // runtime). Optional so lower-level tests can render this hook without them.
  ensureStaleDayEditAllowed?: StaleDayEditGuard
): BedManagementActions => {
  const validation = usePatientValidation();
  const bedAudit = useBedAudit(record);

  const recordRef = useRef(record);
  useEffect(() => {
    recordRef.current = record;
  }, [record]);

  const dispatchAndWait = useCallback(
    (action: BedAction): Promise<boolean> =>
      executeBedManagementAction({
        currentRecord: recordRef.current,
        action,
        validation,
        bedAudit,
        patchRecord,
        ensureStaleDayEditAllowed,
      }),
    [validation, patchRecord, bedAudit, ensureStaleDayEditAllowed]
  );

  const dispatch = useCallback(
    (action: BedAction) => {
      void dispatchAndWait(action);
    },
    [dispatchAndWait]
  );

  return useMemoizedBedManagementActions(dispatch, dispatchAndWait);
};
