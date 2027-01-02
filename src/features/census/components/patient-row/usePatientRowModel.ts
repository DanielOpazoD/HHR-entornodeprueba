import { useCallback, useMemo, useState } from 'react';
import type { PatientData } from '@/types/domain/patient';
import type { PatientFieldValue } from '@/types/valueTypes';
import type { ConfirmedBedOccupantIdentity } from '@/types/domain/intentionalBedClear';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useConfirmDialog } from '@/context/UIContext';
import { buildConfirmedBedOccupantIdentity } from '@/hooks/controllers/intentionalBedClearController';
import {
  executeToggleBedModeController,
  executeToggleClinicalCribController,
  executeToggleCompanionCribController,
} from '@/features/census/controllers/patientBedConfigCardController';
import type { ControllerConfirmDescriptor } from '@/features/census/types/confirmDescriptor';
import { derivePatientRowState } from '../../controllers/patientRowMainViewController';
import { buildPatientRowBindings } from '../../controllers/patientRowBindingsController';
import type { PatientRowSaveResult } from './inputCellTypes';
import type {
  PatientActionMenuIndicators,
  PatientRowBedConfigActions,
  PatientRowBindings,
  PatientRowInputHandlers,
  PatientRowModalSavers,
  PatientRowPatientField,
  PatientRowPatientPatch,
  PatientRowProps,
  PatientRowRuntime,
  PatientRowUiState,
} from './patientRowContracts';
import {
  usePatientRowCribInputHandlers,
  usePatientRowMainInputHandlers,
} from './usePatientRowInputHandlers';

type PatientRowModalKind =
  'demographics' | 'clinicalDocuments' | 'examRequest' | 'imagingRequest' | 'history' | null;

type PatientRowModalName = Exclude<PatientRowModalKind, null>;

export const usePatientRowUiState = (): PatientRowUiState => {
  const [activeModal, setActiveModal] = useState<PatientRowModalKind>(null);

  const openModal = useCallback((modal: PatientRowModalName) => {
    setActiveModal(modal);
  }, []);

  const closeModal = useCallback((modal: PatientRowModalName) => {
    setActiveModal(current => (current === modal ? null : current));
  }, []);

  return useMemo(
    () => ({
      showDemographics: activeModal === 'demographics',
      showClinicalDocuments: activeModal === 'clinicalDocuments',
      showExamRequest: activeModal === 'examRequest',
      showImagingRequest: activeModal === 'imagingRequest',
      showHistory: activeModal === 'history',
      openDemographics: () => openModal('demographics'),
      closeDemographics: () => closeModal('demographics'),
      openClinicalDocuments: () => openModal('clinicalDocuments'),
      closeClinicalDocuments: () => closeModal('clinicalDocuments'),
      openExamRequest: () => openModal('examRequest'),
      closeExamRequest: () => closeModal('examRequest'),
      openImagingRequest: () => openModal('imagingRequest'),
      closeImagingRequest: () => closeModal('imagingRequest'),
      openHistory: () => openModal('history'),
      closeHistory: () => closeModal('history'),
    }),
    [activeModal, closeModal, openModal]
  );
};

interface UsePatientRowBedConfigActionsParams {
  bedId: string;
  isCunaMode: boolean;
  hasCompanion: boolean;
  hasClinicalCrib: boolean;
  clinicalCrib?: PatientData;
  getRecordLastUpdated?: () => string | undefined;
  updatePatient: (
    bedId: string,
    field: 'bedMode' | 'hasCompanionCrib',
    value: 'Cama' | 'Cuna' | boolean
  ) => void;
  updateClinicalCrib: (
    bedId: string,
    field: 'create' | 'remove',
    value?: undefined,
    confirmedLastUpdated?: string,
    confirmedOccupant?: ConfirmedBedOccupantIdentity
  ) => void | Promise<boolean>;
  confirm: (options: ControllerConfirmDescriptor) => Promise<boolean>;
  alert: (message: string, title?: string) => Promise<void>;
}

export const usePatientRowBedConfigActions = ({
  bedId,
  isCunaMode,
  hasCompanion,
  hasClinicalCrib,
  clinicalCrib,
  getRecordLastUpdated,
  updatePatient,
  updateClinicalCrib,
  confirm,
  alert: showAlert,
}: UsePatientRowBedConfigActionsParams): PatientRowBedConfigActions => {
  const toggleBedMode = useCallback(async () => {
    await executeToggleBedModeController({
      bedId,
      isCunaMode,
      hasCompanion,
      updatePatient,
      confirm,
    });
  }, [bedId, confirm, hasCompanion, isCunaMode, updatePatient]);

  const toggleCompanionCrib = useCallback(async () => {
    await executeToggleCompanionCribController({
      bedId,
      isCunaMode,
      hasCompanion,
      updatePatient,
      alert: showAlert,
    });
  }, [bedId, hasCompanion, isCunaMode, showAlert, updatePatient]);

  const toggleClinicalCrib = useCallback(() => {
    executeToggleClinicalCribController({
      bedId,
      hasClinicalCrib,
      updateClinicalCrib,
    });
  }, [bedId, hasClinicalCrib, updateClinicalCrib]);

  const removeClinicalCrib = useCallback(async () => {
    // Keep this revision through confirmation so intervening writes still conflict.
    const confirmedLastUpdated = getRecordLastUpdated?.();
    if (!clinicalCrib || !confirmedLastUpdated) {
      await showAlert(
        'No fue posible confirmar la versión vigente de la cuna. Recarga el censo antes de volver a intentar.',
        'Acción bloqueada'
      );
      return;
    }
    const confirmedOccupant = buildConfirmedBedOccupantIdentity(clinicalCrib);
    const confirmed = await confirm({
      title: 'Limpiar cuna',
      message: '¿Está seguro de limpiar los datos de esta cuna?',
      confirmText: 'Sí, limpiar',
      cancelText: 'Cancelar',
      variant: 'warning',
    });
    if (confirmed) {
      await updateClinicalCrib(bedId, 'remove', undefined, confirmedLastUpdated, confirmedOccupant);
    }
  }, [bedId, clinicalCrib, confirm, getRecordLastUpdated, showAlert, updateClinicalCrib]);

  return useMemo(
    () => ({
      toggleBedMode,
      toggleCompanionCrib,
      toggleClinicalCrib,
      removeClinicalCrib,
    }),
    [removeClinicalCrib, toggleBedMode, toggleClinicalCrib, toggleCompanionCrib]
  );
};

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

export const usePatientRowModel = (
  props: PatientRowProps & { indicators?: PatientActionMenuIndicators }
): PatientRowBindings => {
  const { bed, data, currentDateString, getRecordLastUpdated, onAction, isSubRow = false } = props;
  const {
    updatePatient,
    updatePatientMultiple,
    clearPatient,
    updateClinicalCrib,
    updateClinicalCribMultiple,
    toggleBedType,
    toggleBlockBed,
    updateBlockedReason,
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
        onUpdateBlockedReason: updateBlockedReason
          ? reason => updateBlockedReason(bed.id, reason)
          : undefined,
        onUnblockBed: toggleBlockBed
          ? () => {
              if (data.isBlocked) {
                toggleBlockBed(bed.id);
              }
            }
          : undefined,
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
      toggleBlockBed,
      uiState,
      updateBlockedReason,
      updateClinicalCrib,
    ]
  );

  return useMemo(() => buildPatientRowBindings({ ...props, runtime }), [props, runtime]);
};
