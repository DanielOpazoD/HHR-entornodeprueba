import type {
  CensusEmailConfigModal,
  CensusEmailPreSendModal,
} from '@/features/census/public-components';
import React from 'react';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import type { AppContentRuntime } from '@/components/layout/app-content/useAppContentRuntime';
import { useReminderCenter } from '@/context/reminderCenterContextContract';

interface PatientSearchOverlayModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigateToDate?: (isoDate: string) => void;
}

export interface AppContentOverlayViews {
  CensusEmailConfigModal: typeof CensusEmailConfigModal;
  CensusEmailPreSendModal?: typeof CensusEmailPreSendModal;
  GlobalPatientSearchModal: React.ComponentType<PatientSearchOverlayModalProps>;
  ReminderModal?: React.ComponentType;
}

export interface AppContentOverlaysProps {
  ui: UseUIStateReturn;
  runtime: AppContentRuntime;
  onOpenCensusDate?: (isoDate: string) => void;
  overlayViews?: AppContentOverlayViews;
}

export const AppContentOverlays: React.FC<AppContentOverlaysProps> = ({
  ui,
  runtime,
  onOpenCensusDate,
  overlayViews,
}) => {
  const { isOpen: isReminderCenterOpen } = useReminderCenter();
  const {
    censusEmail,
    dateNav: { currentDateString },
    nurseSignature,
  } = runtime;
  const CensusEmailConfigModal = overlayViews?.CensusEmailConfigModal;
  const CensusEmailPreSendModal = overlayViews?.CensusEmailPreSendModal;
  const GlobalPatientSearchModal = overlayViews?.GlobalPatientSearchModal;
  const ReminderModal = overlayViews?.ReminderModal;

  return (
    <>
      {isReminderCenterOpen && ReminderModal && (
        <React.Suspense fallback={null}>
          <ReminderModal />
        </React.Suspense>
      )}

      {censusEmail.showEmailConfig && CensusEmailConfigModal && (
        <React.Suspense fallback={null}>
          <CensusEmailConfigModal
            isOpen
            onClose={() => censusEmail.setShowEmailConfig(false)}
            onKeepLocal={() => censusEmail.setShowEmailConfig(false, true)}
            {...censusEmail}
            date={currentDateString}
            nursesSignature={nurseSignature}
          />
        </React.Suspense>
      )}

      {censusEmail.preSendReview && CensusEmailPreSendModal && (
        <React.Suspense fallback={null}>
          <CensusEmailPreSendModal
            isOpen
            date={currentDateString}
            review={censusEmail.preSendReview}
          />
        </React.Suspense>
      )}

      {ui.patientSearchModal.isOpen && GlobalPatientSearchModal && (
        <React.Suspense fallback={null}>
          <GlobalPatientSearchModal
            isOpen={ui.patientSearchModal.isOpen}
            onClose={ui.patientSearchModal.close}
            onNavigateToDate={onOpenCensusDate}
          />
        </React.Suspense>
      )}
    </>
  );
};
