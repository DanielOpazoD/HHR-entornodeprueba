import React, { Suspense, useCallback, useMemo } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useNotification } from '@/context/UIContext';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveEmptyBedSaveAction } from '@/features/census/controllers/admitPatientController';
import { useAdmitPatient } from '@/features/census/hooks/useAdmitPatient';
import { createScopedLogger } from '@/services/utils/loggerScope';
import type { PatientData } from '@/types/domain/patient';

const censusTableAdmitLogger = createScopedLogger('CensusTableAdmit');

const LazyDemographicsModal = lazyWithRetry(() =>
  import('@/features/census/components/demographics/DemographicsModal').then(module => ({
    default: module.DemographicsModal,
  }))
);

export interface CensusEmptyBedAdmissionModalsProps {
  currentDateString: string;
  activeEmptyBedId: string | null;
  onCloseEmptyBedDemographics: () => void;
}

/**
 * Mounted lazily only while an empty-bed admission modal is open so normal census rendering
 * neither subscribes CensusTable to full-record updates nor pulls admission/write services
 * into the synchronous CensusView startup graph.
 */
export const CensusEmptyBedAdmissionModals: React.FC<CensusEmptyBedAdmissionModalsProps> = ({
  currentDateString,
  activeEmptyBedId,
  onCloseEmptyBedDemographics,
}) => {
  const { updatePatientMultiple } = useDailyRecordBedActions();
  const record = useDailyRecordRecord();
  const admitPatient = useAdmitPatient();
  const { error: notifyError } = useNotification();

  const emptyBedData = useMemo(
    () => (activeEmptyBedId ? createEmptyPatient(activeEmptyBedId) : null),
    [activeEmptyBedId]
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
            ...action.input,
            recordDate: currentDateString,
            baseRecord: record,
          });
          if (outcome.status === 'success' || outcome.status === 'degraded') {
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
            outcomeStatus: outcome.status,
            issues: outcome.issues,
          });
          notifyError(
            'No se pudo registrar la admisión',
            outcome.userSafeMessage ||
              outcome.issues[0]?.message ||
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

  return activeEmptyBedId && emptyBedData ? (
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
      />
    </Suspense>
  ) : null;
};
