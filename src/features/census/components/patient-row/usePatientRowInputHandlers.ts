import { registerPendingCensusEdit } from '@/hooks/useCensusSyncProtection';
import type { CesareanLabor, DeliveryRoute, PatientData } from '@/types/domain/patient';

import type { PatientRowSaveResult } from './inputCellTypes';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';

import type {
  PatientRowPatientDocumentType,
  PatientRowPatientField,
  PatientRowPatientPatch,
} from '@/features/census/components/patient-row/patientRowContracts';
import { PatientFieldValue } from '@/types/valueTypes';
import {
  buildDeliveryRoutePatch,
  buildPatientRowSaveScopeKey,
  resolveNextDocumentType,
} from '@/features/census/controllers/patientRowInputController';
import { usePatientRowCommandHandlers } from '@/features/census/components/patient-row/usePatientRowCommandHandlers';

const runHarmonizeEpisodeDemographicsHistory = (params: {
  currentDate: string;
  sourcePatient: PatientData;
  updatedFields: PatientRowPatientPatch;
  isClinicalCribPatient?: boolean;
}): void => {
  void import('@/features/census/controllers/patientDemographicsEpisodeSyncController')
    .then(({ harmonizeEpisodeDemographicsHistorySafely }) => {
      harmonizeEpisodeDemographicsHistorySafely(params);
    })
    .catch(() => undefined);
};

const scheduleHarmonizeIfSaved = (
  result: PatientRowSaveResult,
  params: Parameters<typeof runHarmonizeEpisodeDemographicsHistory>[0]
): void => {
  if (result === false || isClinicalSubmission(params.updatedFields)) return;
  if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
    void Promise.resolve(result)
      .then(saved => {
        if (saved !== false) {
          runHarmonizeEpisodeDemographicsHistory(params);
        }
      })
      .catch(() => undefined);
    return;
  }
  runHarmonizeEpisodeDemographicsHistory(params);
};

const CLINICAL_INITIAL_BLOCK_COALESCE_MS = 400;
const hasPatientRowPatchFields = (fields: PatientRowPatientPatch): boolean =>
  Object.keys(fields).length > 0;
const CLINICAL_SUBMISSION_FIELDS = new Set([
  'specialty',
  'pathology',
  'diagnosisManualOverride',
  'diagnosisManualOverrideBase',
  'cie10Code',
  'cie10Description',
  'treatingPhysicianId',
  'treatingPhysicianName',
  'dismissedTreatingPhysician',
  'secondarySpecialty',
  'ginecobstetriciaType',
  'deliveryRoute',
  'deliveryDate',
  'deliveryCesareanLabor',
]);

const isClinicalSubmission = (fields: PatientRowPatientPatch) =>
  Object.keys(fields).every(field => CLINICAL_SUBMISSION_FIELDS.has(field));

interface UsePatientRowMainInputHandlersParams {
  bedId: string;
  currentDateString: string;
  data: PatientData;
  documentType?: PatientRowPatientDocumentType;
  updatePatient: (bedId: string, field: PatientRowPatientField, value: PatientFieldValue) => void;
  updatePatientMultiple: (bedId: string, fields: PatientRowPatientPatch) => PatientRowSaveResult;
}

interface UsePatientRowCribInputHandlersParams {
  bedId: string;
  currentDateString: string;
  data?: PatientData;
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

interface UsePatientRowUpdateAdapterParams {
  bedId: string;
  updateSingle: (bedId: string, field: PatientRowPatientField, value: PatientFieldValue) => void;
  updateMany: (bedId: string, fields: PatientRowPatientPatch) => PatientRowSaveResult;
  coalesceClinicalInitialBlock?: boolean;
  scopeKey: string;
}

const usePatientRowUpdateAdapter = ({
  bedId,
  updateSingle,
  updateMany,
  coalesceClinicalInitialBlock = false,
  scopeKey,
}: UsePatientRowUpdateAdapterParams) => {
  const currentScopeRef = useRef<string | null>(scopeKey);
  useLayoutEffect(() => {
    currentScopeRef.current = scopeKey;
  }, [scopeKey]);
  const updateManyRef = useRef(updateMany);
  useLayoutEffect(() => {
    updateManyRef.current = updateMany;
  }, [updateMany]);

  // Only the main row's inline diagnosis waits for typing to stop.
  const diagnosis = useMemo(() => {
    if (!coalesceClinicalInitialBlock) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let draft: PatientRowPatientPatch | undefined;
    let unregister: (() => void) | undefined;
    const cancel = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      draft = undefined;
      unregister?.();
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
    const flush = () => {
      if (!draft) return;
      const fields = draft;
      cancel();
      if (currentScopeRef.current === scopeKey) return updateManyRef.current(bedId, fields);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    const queue = (fields: PatientRowPatientPatch) => {
      draft = fields;
      if (timer === undefined) {
        unregister = registerPendingCensusEdit(flush);
        window.addEventListener('pagehide', flush);
        document.addEventListener('visibilitychange', onVisibility);
      } else clearTimeout(timer);
      timer = setTimeout(flush, CLINICAL_INITIAL_BLOCK_COALESCE_MS);
    };
    return { queue, flush, cancel };
  }, [bedId, scopeKey, coalesceClinicalInitialBlock]);

  useEffect(
    () => () => {
      void diagnosis?.flush();
    },
    [diagnosis]
  );
  useEffect(() => {
    currentScopeRef.current = scopeKey;
    return () => {
      if (currentScopeRef.current === scopeKey) currentScopeRef.current = null;
    };
  }, [scopeKey]);

  const updateField = useMemo(() => {
    return (field: PatientRowPatientField, value: PatientFieldValue) => {
      if (currentScopeRef.current !== scopeKey) return;
      if (field === 'specialty') {
        void updateMany(bedId, { specialty: value as PatientData['specialty'] });
        return;
      }
      if (!diagnosis || field !== 'pathology') {
        updateSingle(bedId, field, value);
        return;
      }
      diagnosis.queue({ pathology: value as PatientData['pathology'] });
    };
  }, [bedId, scopeKey, diagnosis, updateMany, updateSingle]);

  const updateMultiple = useMemo(() => {
    return (fields: PatientRowPatientPatch): PatientRowSaveResult => {
      if (currentScopeRef.current !== scopeKey) return false;
      // A submitted diagnosis supersedes any older inline draft still waiting for its timer.
      if (Object.prototype.hasOwnProperty.call(fields, 'pathology')) {
        diagnosis?.cancel();
      }
      // Identity/admission forms retain their atomic command and existing replacement guards.
      // Only the clinical editor may separate an explicit specialty from its clinical companions.
      if (typeof fields.specialty !== 'string' || !isClinicalSubmission(fields)) {
        return updateMany(bedId, fields);
      }
      const { specialty, ...remainingFields } = fields;
      // The authority applies these derived clears atomically with the scalar decision.
      for (const key of [
        'secondarySpecialty',
        'ginecobstetriciaType',
        'deliveryRoute',
        'deliveryDate',
        'deliveryCesareanLabor',
      ] as const) {
        if (remainingFields[key] === undefined) delete remainingFields[key];
      }
      return (async () => {
        const saved = await updateMany(bedId, { specialty });
        if (saved !== true || currentScopeRef.current !== scopeKey) return false;
        if (!hasPatientRowPatchFields(remainingFields)) return true;
        return (await updateMany(bedId, remainingFields)) === true;
      })();
    };
  }, [bedId, scopeKey, diagnosis, updateMany]);

  return {
    updateField,
    updateMultiple,
  };
};

export const usePatientRowMainInputHandlers = ({
  bedId,
  currentDateString,
  data,
  documentType,
  updatePatient,
  updatePatientMultiple,
}: UsePatientRowMainInputHandlersParams) => {
  const { updateField, updateMultiple } = usePatientRowUpdateAdapter({
    bedId,
    updateSingle: updatePatient,
    updateMany: updatePatientMultiple,
    coalesceClinicalInitialBlock: true,
    scopeKey: buildPatientRowSaveScopeKey(currentDateString, data, bedId),
  });

  const commandHandlers = usePatientRowCommandHandlers({ updateField, updateMultiple });

  const toggleDocumentType = useCallback(() => {
    const nextDocumentType = resolveNextDocumentType(documentType);
    updateField('documentType', nextDocumentType);
  }, [documentType, updateField]);

  const handleDeliveryRouteChange = useCallback(
    (
      route: DeliveryRoute | undefined,
      date: string | undefined,
      cesareanLabor: CesareanLabor | undefined
    ) => {
      updateMultiple(buildDeliveryRoutePatch(route, date, cesareanLabor));
    },
    [updateMultiple]
  );

  const handleDemographicsSave = useCallback(
    (updatedFields: PatientRowPatientPatch) => {
      const result = commandHandlers.handleDemographicsSave(updatedFields);
      scheduleHarmonizeIfSaved(result, {
        currentDate: currentDateString,
        sourcePatient: data,
        updatedFields,
      });
      return result;
    },
    [commandHandlers, currentDateString, data]
  );

  return {
    ...commandHandlers,
    handleDemographicsSave,
    toggleDocumentType,
    handleDeliveryRouteChange,
  };
};

export const usePatientRowCribInputHandlers = ({
  bedId,
  currentDateString,
  data,
  updateClinicalCrib,
  updateClinicalCribMultiple,
}: UsePatientRowCribInputHandlersParams) => {
  const { updateField, updateMultiple } = usePatientRowUpdateAdapter({
    bedId,
    updateSingle: updateClinicalCrib,
    updateMany: updateClinicalCribMultiple,
    scopeKey: buildPatientRowSaveScopeKey(currentDateString, data, bedId, true),
  });

  const commandHandlers = usePatientRowCommandHandlers({ updateField, updateMultiple });

  const handleCribDemographicsSave = useCallback(
    (updatedFields: PatientRowPatientPatch) => {
      const result = commandHandlers.handleDemographicsSave(updatedFields);
      if (!data) {
        return result;
      }

      scheduleHarmonizeIfSaved(result, {
        currentDate: currentDateString,
        sourcePatient: data,
        updatedFields,
        isClinicalCribPatient: true,
      });
      return result;
    },
    [commandHandlers, currentDateString, data]
  );

  return {
    handleCribTextChange: commandHandlers.handleTextChange,
    handleCribTextValueChange: commandHandlers.handleTextValueChange,
    handleCribCheckboxChange: commandHandlers.handleCheckboxChange,
    handleCribDevicesChange: commandHandlers.handleDevicesChange,
    handleCribDeviceDetailsChange: commandHandlers.handleDeviceDetailsChange,
    handleCribDeviceHistoryChange: commandHandlers.handleDeviceHistoryChange,
    handleCribDemographicsSave,
  };
};
