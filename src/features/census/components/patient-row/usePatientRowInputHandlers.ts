import { guardAuthoringSession } from '@/services/session/authoringSession';
import { registerPendingCensusEdit } from '@/hooks/useCensusSyncProtection';
import type { CesareanLabor, DeliveryRoute, PatientData } from '@/types/domain/patient';

import type {
  PatientRowSaveResult,
  CheckHandler,
  DebouncedTextHandler,
  EventTextHandler,
  DeviceHandlers,
} from './inputCellTypes';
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

interface PatientRowCommands {
  handleTextChange: EventTextHandler;
  handleTextValueChange: DebouncedTextHandler;
  handleCheckboxChange: CheckHandler;
  handleDevicesChange: DeviceHandlers['onDevicesChange'];
  handleDeviceDetailsChange: DeviceHandlers['onDeviceDetailsChange'];
  handleDeviceHistoryChange: DeviceHandlers['onDeviceHistoryChange'];
  handleDemographicsSave: (fields: PatientRowPatientPatch) => PatientRowSaveResult;
}

export const usePatientRowCommandHandlers = ({
  updateField,
  updateMultiple,
}: {
  updateField: (field: PatientRowPatientField, value: PatientFieldValue) => void;
  updateMultiple: PatientRowCommands['handleDemographicsSave'];
}) => {
  const inputs = useMemo<Omit<PatientRowCommands, 'handleDemographicsSave'>>(
    () => ({
      handleTextChange: field => event => updateField(field, event.target.value),
      handleTextValueChange: field => value => updateField(field, value),
      handleCheckboxChange: field => event => updateField(field, event.target.checked),
      handleDevicesChange: devices => updateField('devices', devices),
      handleDeviceDetailsChange: details => updateField('deviceDetails', details),
      handleDeviceHistoryChange: history => updateField('deviceInstanceHistory', history),
    }),
    [updateField]
  );
  return { ...inputs, handleDemographicsSave: updateMultiple };
};

const scheduleHarmonizeIfSaved = (
  result: PatientRowSaveResult,
  params: {
    currentDate: string;
    sourcePatient: PatientData;
    updatedFields: PatientRowPatientPatch;
    isClinicalCribPatient?: boolean;
  }
) => {
  if (result === false || isClinicalSubmission(params.updatedFields)) return;
  const { isCurrent: current } = guardAuthoringSession();
  void Promise.resolve(result)
    .then(async saved => {
      if (saved === false || !current()) return;
      const { harmonizeEpisodeDemographicsHistorySafely } =
        await import('@/features/census/controllers/patientDemographicsEpisodeSyncController');
      if (current()) harmonizeEpisodeDemographicsHistorySafely(params);
    })
    .catch(() => undefined);
};

const CLINICAL_INITIAL_BLOCK_COALESCE_MS = 400;
const SPECIALTY_DERIVED_FIELDS = [
  'secondarySpecialty',
  'ginecobstetriciaType',
  'deliveryRoute',
  'deliveryDate',
  'deliveryCesareanLabor',
] as const;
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
  ...SPECIALTY_DERIVED_FIELDS,
]);

const isClinicalSubmission = (fields: PatientRowPatientPatch) =>
  Object.keys(fields).every(field => CLINICAL_SUBMISSION_FIELDS.has(field));

interface RowScope {
  bedId: string;
  currentDateString: string;
  data?: PatientData;
}
type UpdateField = (bedId: string, field: PatientRowPatientField, value: PatientFieldValue) => void;
type UpdateFields = (bedId: string, fields: PatientRowPatientPatch) => PatientRowSaveResult;

interface UsePatientRowMainInputHandlersParams extends RowScope {
  data: PatientData;
  documentType?: PatientRowPatientDocumentType;
  updatePatient: UpdateField;
  updatePatientMultiple: UpdateFields;
}
interface UsePatientRowCribInputHandlersParams extends RowScope {
  updateClinicalCrib: UpdateField;
  updateClinicalCribMultiple: UpdateFields;
}

const useRowInputs = (
  { bedId, currentDateString, data }: RowScope,
  updateSingle: UpdateField,
  updateMany: UpdateFields,
  isCrib = false
) => {
  const scopeKey = buildPatientRowSaveScopeKey(currentDateString, data, bedId, isCrib);
  const currentScopeRef = useRef<string | null>(scopeKey);
  const updateManyRef = useRef(updateMany);
  useLayoutEffect(() => {
    currentScopeRef.current = scopeKey;
    updateManyRef.current = updateMany;
  }, [scopeKey, updateMany]);

  // Only the main row's inline diagnosis waits for typing to stop.
  const diagnosis = useMemo(() => {
    if (isCrib) return;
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
  }, [bedId, scopeKey, isCrib]);

  useEffect(() => {
    currentScopeRef.current = scopeKey;
    return () => {
      // A replacement already owns the ref on a scope change. Flush only for the outgoing owner.
      void diagnosis?.flush();
      if (currentScopeRef.current === scopeKey) currentScopeRef.current = null;
    };
  }, [scopeKey, diagnosis]);

  const updateField = useCallback(
    (field: PatientRowPatientField, value: PatientFieldValue) => {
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
    },
    [bedId, scopeKey, diagnosis, updateMany, updateSingle]
  );

  const updateMultiple = useCallback(
    (fields: PatientRowPatientPatch): PatientRowSaveResult => {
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
      for (const key of SPECIALTY_DERIVED_FIELDS) {
        if (remainingFields[key] === undefined) delete remainingFields[key];
      }
      return (async () => {
        const author = guardAuthoringSession();
        const saved = await updateMany(bedId, { specialty });
        if (saved !== true || currentScopeRef.current !== scopeKey || !author.isCurrent())
          return false;
        if (!Object.keys(remainingFields).length) return true;
        return (await updateManyRef.current(bedId, remainingFields)) === true;
      })();
    },
    [bedId, scopeKey, diagnosis, updateMany]
  );

  const saveDemographics = useCallback(
    (updatedFields: PatientRowPatientPatch) => {
      const result = updateMultiple(updatedFields);
      if (data)
        scheduleHarmonizeIfSaved(result, {
          currentDate: currentDateString,
          sourcePatient: data,
          updatedFields,
          ...(isCrib ? { isClinicalCribPatient: true } : {}),
        });
      return result;
    },
    [updateMultiple, currentDateString, data, isCrib]
  );
  const commands = usePatientRowCommandHandlers({ updateField, updateMultiple: saveDemographics });
  return { commands, updateField, updateMultiple };
};

export const usePatientRowMainInputHandlers = (params: UsePatientRowMainInputHandlersParams) => {
  const { documentType, updatePatient, updatePatientMultiple } = params;
  const { commands, updateField, updateMultiple } = useRowInputs(
    params,
    updatePatient,
    updatePatientMultiple
  );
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

  return {
    ...commands,
    toggleDocumentType,
    handleDeliveryRouteChange,
  };
};

export const usePatientRowCribInputHandlers = (params: UsePatientRowCribInputHandlersParams) => {
  const { commands } = useRowInputs(
    params,
    params.updateClinicalCrib,
    params.updateClinicalCribMultiple,
    true
  );
  return {
    handleCribTextChange: commands.handleTextChange,
    handleCribTextValueChange: commands.handleTextValueChange,
    handleCribCheckboxChange: commands.handleCheckboxChange,
    handleCribDevicesChange: commands.handleDevicesChange,
    handleCribDeviceDetailsChange: commands.handleDeviceDetailsChange,
    handleCribDeviceHistoryChange: commands.handleDeviceHistoryChange,
    handleCribDemographicsSave: commands.handleDemographicsSave,
  };
};
