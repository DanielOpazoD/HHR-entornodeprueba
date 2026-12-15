import type { CensusEmailConfigModal } from '@/features/census/public-components';
import React from 'react';
import StorageStatusBadge from '@/components/layout/StorageStatusBadge';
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
            recipients={censusEmail.recipients}
            onRecipientsChange={censusEmail.setRecipients}
            recipientLists={censusEmail.recipientLists}
            activeRecipientListId={censusEmail.activeRecipientListId}
            onActiveRecipientListChange={censusEmail.setActiveRecipientListId}
            onCreateRecipientList={censusEmail.createRecipientList}
            onRenameRecipientList={censusEmail.renameActiveRecipientList}
            onDeleteRecipientList={censusEmail.deleteRecipientList}
            recipientsSource={censusEmail.recipientsSource}
            isRecipientsSyncing={censusEmail.isRecipientsSyncing}
            recipientReview={censusEmail.recipientReview}
            recipientsSyncError={censusEmail.recipientsSyncError}
            message={censusEmail.message}
            onMessageChange={censusEmail.onMessageChange}
            onResetMessage={censusEmail.onResetMessage}
            date={currentDateString}
            nursesSignature={nurseSignature}
            isAdminUser={censusEmail.isAdminUser}
            testModeEnabled={censusEmail.testModeEnabled}
            onTestModeChange={censusEmail.setTestModeEnabled}
            testRecipient={censusEmail.testRecipient}
            onTestRecipientChange={censusEmail.setTestRecipient}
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

      <StorageStatusBadge />
    </>
  );
};
