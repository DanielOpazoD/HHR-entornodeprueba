import React, { Suspense, useCallback, useMemo } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useDailyRecordBeds, useDailyRecordData } from '@/context/DailyRecordContext';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useNotification } from '@/context/UIContext';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveEmptyBedSaveAction } from '@/features/census/controllers/admitPatientGate';
import { useAdmitPatient } from '@/features/census/hooks/useAdmitPatient';
import { createScopedLogger } from '@/services/utils/loggerScope';
import type { PatientData } from '@/types/domain/patient';
import type { EloisaManualPatientPayload } from '@/features/rayen-import/manual-import';

const censusTableAdmitLogger = createScopedLogger('CensusTableAdmit');
const EMPTY_BED_OPTIONS: Array<{ id: string; label: string }> = [];

const LazyDemographicsModal = lazyWithRetry(() =>
  import('@/features/census/components/demographics/DemographicsModal').then(module => ({
    default: module.DemographicsModal,
  }))
);
const LazyEloisaPatientCodeImportModal = lazyWithRetry(() =>
  import('@/features/rayen-import/manual-import').then(module => ({
    default: module.EloisaPatientCodeImportModal,
  }))
);

export interface CensusEmptyBedAdmissionModalsProps {
  currentDateString: string;
  activeEmptyBedId: string | null;
  isEloisaCodeImportOpen: boolean;
  onCloseEmptyBedDemographics: () => void;
  onOpenEloisaCodeImport: () => void;
  onCloseEloisaCodeImport: () => void;
}

/**
 * Mounted lazily only while an empty-bed admission modal is open so normal census rendering
 * neither subscribes CensusTable to full-record updates nor pulls admission/write services
 * into the synchronous CensusView startup graph.
 */
export const CensusEmptyBedAdmissionModals: React.FC<CensusEmptyBedAdmissionModalsProps> = ({
  currentDateString,
  activeEmptyBedId,
  isEloisaCodeImportOpen,
  onCloseEmptyBedDemographics,
  onOpenEloisaCodeImport,
  onCloseEloisaCodeImport,
}) => {
  const { updatePatientMultiple } = useDailyRecordBedActions();
  const { record } = useDailyRecordData();
  const beds = useDailyRecordBeds();
  const admitPatient = useAdmitPatient();
  const { error: notifyError, success: notifySuccess } = useNotification();

  const emptyBedData = useMemo(
    () => (activeEmptyBedId ? createEmptyPatient(activeEmptyBedId) : null),
    [activeEmptyBedId]
  );

  const emptyBedOptions = useMemo(() => {
    if (!isEloisaCodeImportOpen) return EMPTY_BED_OPTIONS;
    return Object.entries(beds ?? {})
      .filter(([, patient]) => !patient?.patientName?.trim() && !patient?.isBlocked)
      .map(([bedId, patient]) => ({ id: bedId, label: patient?.bedName || bedId }));
  }, [beds, isEloisaCodeImportOpen]);

  const importEloisaPatient = useCallback(
    async (payload: EloisaManualPatientPayload, targetBedId: string): Promise<string | null> => {
      const target = record?.beds?.[targetBedId];
      if (!target || target.patientName?.trim() || target.isBlocked) {
        return 'La cama seleccionada ya no está disponible. Actualiza la selección.';
      }
      const [{ findManualPatientDuplicate }, { buildEloisaAdmissionInput }] = await Promise.all([
        import('@/features/rayen-import/manual-import'),
        import('@/features/census/components/eloisaAdmissionInput'),
      ]);
      const duplicate = findManualPatientDuplicate(record, payload);
      if (duplicate) {
        return duplicate.kind === 'rut'
          ? `Este RUT ya está presente en la cama ${duplicate.bedId}. No se creó otro ingreso.`
          : `Este episodio de Eloísa ya está presente en la cama ${duplicate.bedId}.`;
      }
      const outcome = await admitPatient({
        ...buildEloisaAdmissionInput(payload, targetBedId, {
          now: new Date(),
          createId: () => globalThis.crypto.randomUUID(),
        }),
        recordDate: currentDateString,
        baseRecord: record,
      });
      if (outcome.status.status === 'ready' || outcome.status.status === 'degraded') {
        onCloseEloisaCodeImport();
        notifySuccess('Paciente incorporado', `Se agregó a la cama ${targetBedId}.`);
        return null;
      }
      return (
        outcome.applicationOutcome.userSafeMessage ||
        outcome.applicationOutcome.issues[0]?.message ||
        'No se pudo guardar el paciente. No se realizó una escritura parcial.'
      );
    },
    [admitPatient, currentDateString, notifySuccess, onCloseEloisaCodeImport, record]
  );

  const saveEmptyBedDemographics = useCallback(
    async (updatedFields: Partial<PatientData>) => {
      if (!activeEmptyBedId) {
        return;
      }

      const action = resolveEmptyBedSaveAction(updatedFields);

      switch (action.kind) {
        case 'noop':
          onCloseEmptyBedDemographics();
          return;
        case 'admit-command': {
          const outcome = await admitPatient({
            bedId: activeEmptyBedId,
            patientName: action.input.patientName,
            rut: action.input.rut,
            admissionDate: action.input.admissionDate,
            pathology: action.input.pathology,
            recordDate: currentDateString,
            baseRecord: record,
          });
          if (outcome.status.status === 'ready' || outcome.status.status === 'degraded') {
            onCloseEmptyBedDemographics();
            return;
          }
          // Command rejected the input (blocked / failed). Surface the
          // typed userSafeMessage to the clinician; do NOT fall back to
          // the legacy dispatch, otherwise we would silently bypass the
          // command's guard (e.g., anonymous actor) the user is trying
          // to enforce.
          censusTableAdmitLogger.warn('admitPatientCommand rejected', {
            bedId: activeEmptyBedId,
            outcomeStatus: outcome.status.status,
            issues: outcome.applicationOutcome.issues,
          });
          notifyError(
            'No se pudo registrar la admisión',
            outcome.applicationOutcome.userSafeMessage ||
              outcome.applicationOutcome.issues[0]?.message ||
              'Revisa los datos e intenta nuevamente.'
          );
          return;
        }
        case 'legacy-dispatch':
          updatePatientMultiple(activeEmptyBedId, action.input);
          onCloseEmptyBedDemographics();
          return;
      }
    },
    [
      activeEmptyBedId,
      admitPatient,
      currentDateString,
      notifyError,
      onCloseEmptyBedDemographics,
      record,
      updatePatientMultiple,
    ]
  );

  return (
    <>
      {activeEmptyBedId && emptyBedData ? (
        <Suspense fallback={null}>
          <LazyDemographicsModal
            isOpen
            onClose={onCloseEmptyBedDemographics}
            onCancel={onCloseEmptyBedDemographics}
            onEmptySave={onCloseEmptyBedDemographics}
            data={emptyBedData}
            onSave={saveEmptyBedDemographics}
            bedId={activeEmptyBedId}
            recordDate={currentDateString}
            requiresCompleteDemographics
            onImportEloisaCode={onOpenEloisaCodeImport}
          />
        </Suspense>
      ) : null}

      {isEloisaCodeImportOpen ? (
        <Suspense fallback={null}>
          <LazyEloisaPatientCodeImportModal
            isOpen
            emptyBeds={emptyBedOptions}
            onClose={onCloseEloisaCodeImport}
            onConfirm={importEloisaPatient}
          />
        </Suspense>
      ) : null}
    </>
  );
};
