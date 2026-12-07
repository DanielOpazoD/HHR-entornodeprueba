import { useCallback, useMemo } from 'react';
import type { PatientData } from '@/types/domain/patient';
import type { PatientFieldValue } from '@/types/valueTypes';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useConfirmDialog } from '@/context/UIContext';
import type { PatientRowAction } from '@/features/census/types/patientRowActionTypes';
import { derivePatientRowState } from '../../controllers/patientRowStateController';
import {
  buildPatientRowBindings,
  type PatientRowBindingsInput,
} from '../../controllers/patientRowBindingsController';
import type { PatientRowSaveResult } from './inputCellTypes';
import type { PatientRowPatientField, PatientRowPatientPatch } from './patientRowContracts';
import type {
  PatientRowBindings,
  PatientRowInputHandlers,
  PatientRowModalSavers,
  PatientRowRuntime,
} from './patientRowRuntimeContracts';
import { usePatientRowBedConfigActions } from './usePatientRowBedConfigActions';
import {
  usePatientRowCribInputHandlers,
  usePatientRowMainInputHandlers,
} from './usePatientRowInputHandlers';
import { usePatientRowUiState } from './usePatientRowUiState';

export interface UsePatientRowEditingHandlersParams {
  bedId: string;
  currentDateString: string;
  data: PatientData;
  isSubRow?: boolean;
  updatePatient: (bedId: string, field: PatientRowPatientField, value: PatientFieldValue) => void;
  updatePatientMultiple: (bedId: string, fields: PatientRowPatientPatch) => PatientRowSaveResult;
  clearPatient: (bedId: string) => Promise<boolean>;
  updateClinicalCrib: (
    bedId: string,
    field: PatientRowPatientField,
    value: PatientFieldValue
  ) => void;
  updateClinicalCribMultiple: (
    bedId: string,
    fields: PatientRowPatientPatch
  ) => PatientRowSaveResult;
}

export interface PatientRowEditingHandlersResult {
  handlers: PatientRowInputHandlers;
  modalSavers: PatientRowModalSavers;
}

export const usePatientRowEditingHandlers = ({
  bedId,
  currentDateString,
  data,
  isSubRow = false,
  updatePatient,
  updatePatientMultiple,
  clearPatient,
  updateClinicalCrib,
  updateClinicalCribMultiple,
}: UsePatientRowEditingHandlersParams): PatientRowEditingHandlersResult => {
  // The crib row's own data is the crib: its edits are scoped to that newborn's episode (ID-03).
  const cribData = isSubRow ? data : data.clinicalCrib;

  const mainHandlers = usePatientRowMainInputHandlers({
    bedId,
    currentDateString,
    data,
    documentType: data.documentType,
    updatePatient,
    updatePatientMultiple,
  });

  const cribHandlers = usePatientRowCribInputHandlers({
    bedId,
    currentDateString,
    data: cribData,
    updateClinicalCrib,
    updateClinicalCribMultiple,
  });

  const onRevertEmptyDemographics = useCallback(() => {
    void clearPatient(bedId);
  }, [bedId, clearPatient]);

  return useMemo(
    () => ({
      handlers: {
        mainInputChangeHandlers: {
          text: mainHandlers.handleTextChange,
          textValue: mainHandlers.handleTextValueChange,
          check: mainHandlers.handleCheckboxChange,
          devices: mainHandlers.handleDevicesChange,
          deviceDetails: mainHandlers.handleDeviceDetailsChange,
          deviceHistory: mainHandlers.handleDeviceHistoryChange,
          toggleDocType: mainHandlers.toggleDocumentType,
          deliveryRoute: mainHandlers.handleDeliveryRouteChange,
          multiple: mainHandlers.handleDemographicsSave,
        },
        cribInputChangeHandlers: {
          text: cribHandlers.handleCribTextChange,
          textValue: cribHandlers.handleCribTextValueChange,
          check: cribHandlers.handleCribCheckboxChange,
          devices: cribHandlers.handleCribDevicesChange,
          deviceDetails: cribHandlers.handleCribDeviceDetailsChange,
          deviceHistory: cribHandlers.handleCribDeviceHistoryChange,
          multiple: cribHandlers.handleCribDemographicsSave,
        },
      },
      modalSavers: {
        onSaveDemographics: mainHandlers.handleDemographicsSave,
        onSaveCribDemographics: cribHandlers.handleCribDemographicsSave,
        onRevertEmptyDemographics,
      },
    }),
    [
      cribHandlers.handleCribCheckboxChange,
      cribHandlers.handleCribDemographicsSave,
      cribHandlers.handleCribDeviceDetailsChange,
      cribHandlers.handleCribDeviceHistoryChange,
      cribHandlers.handleCribDevicesChange,
      cribHandlers.handleCribTextChange,
      cribHandlers.handleCribTextValueChange,
      mainHandlers.handleCheckboxChange,
      mainHandlers.handleDeliveryRouteChange,
      mainHandlers.handleDemographicsSave,
      mainHandlers.handleDeviceDetailsChange,
      mainHandlers.handleDeviceHistoryChange,
      mainHandlers.handleDevicesChange,
      mainHandlers.handleTextChange,
      mainHandlers.handleTextValueChange,
      mainHandlers.toggleDocumentType,
      onRevertEmptyDemographics,
    ]
  );
};

export interface UsePatientRowModelParams extends PatientRowBindingsInput {
  getRecordLastUpdated?: () => string | undefined;
  onAction: (action: PatientRowAction, bedId: string, patient: PatientData) => void;
}

export const usePatientRowModel = ({
  bed,
  bedType,
  data,
  currentDateString,
  getRecordLastUpdated,
  onAction,
  readOnly,
  clinicalEditingDisabled,
  actionMenuAlign,
  isSubRow,
  role,
  accessProfile,
  indicators,
  style,
}: UsePatientRowModelParams): PatientRowBindings => {
  const {
    updatePatient,
    updatePatientMultiple,
    clearPatient,
    updateClinicalCrib,
    updateClinicalCribMultiple,
    toggleBedType,
  } = useDailyRecordBedActions();
  const { confirm, alert } = useConfirmDialog();

  const rowState = useMemo(() => derivePatientRowState(data), [data]);
  const uiState = usePatientRowUiState();
  const bedConfigActions = usePatientRowBedConfigActions({
    bedId: bed.id,
    isCunaMode: rowState.isCunaMode,
    hasCompanion: rowState.hasCompanion,
    hasClinicalCrib: rowState.hasClinicalCrib,
    clinicalCrib: isSubRow ? data : data.clinicalCrib,
    getRecordLastUpdated,
    updatePatient,
    updateClinicalCrib,
    confirm,
    alert,
  });

  const editingRuntime = usePatientRowEditingHandlers({
    bedId: bed.id,
    currentDateString,
    data,
    isSubRow,
    updatePatient,
    updatePatientMultiple,
    clearPatient,
    updateClinicalCrib,
    updateClinicalCribMultiple,
  });

  const runtime = useMemo<PatientRowRuntime>(
    () => ({
      rowState,
      uiState,
      bedConfigActions,
      handleAction: action => onAction(action, bed.id, data),
      bedTypeToggles: {
        onToggleBedType: () => toggleBedType(bed.id),
        onUpdateClinicalCrib: action => updateClinicalCrib(bed.id, action),
      },
      ...editingRuntime,
    }),
    [
      bed.id,
      bedConfigActions,
      data,
      editingRuntime,
      onAction,
      rowState,
      toggleBedType,
      uiState,
      updateClinicalCrib,
    ]
  );

  return useMemo(
    () =>
      buildPatientRowBindings({
        bed,
        bedType,
        data,
        currentDateString,
        readOnly,
        clinicalEditingDisabled,
        actionMenuAlign,
        isSubRow,
        role,
        accessProfile,
        indicators,
        style,
        runtime,
      }),
    [
      accessProfile,
      actionMenuAlign,
      bed,
      bedType,
      clinicalEditingDisabled,
      currentDateString,
      data,
      indicators,
      isSubRow,
      readOnly,
      role,
      runtime,
      style,
    ]
  );
};
