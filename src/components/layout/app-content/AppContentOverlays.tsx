import React from 'react';
import StorageStatusBadge from '@/components/layout/StorageStatusBadge';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import type { AppContentRuntime } from '@/components/layout/app-content/useAppContentRuntime';
import { useReminderCenter } from '@/context/reminderCenterContextContract';

interface CensusEmailOverlayModalProps {
  isOpen: true;
  onClose: () => void;
  onKeepLocal: () => void;
  recipients: AppContentRuntime['censusEmail']['recipients'];
  onRecipientsChange: AppContentRuntime['censusEmail']['setRecipients'];
  recipientLists: AppContentRuntime['censusEmail']['recipientLists'];
  activeRecipientListId: AppContentRuntime['censusEmail']['activeRecipientListId'];
  onActiveRecipientListChange: AppContentRuntime['censusEmail']['setActiveRecipientListId'];
  onCreateRecipientList: AppContentRuntime['censusEmail']['createRecipientList'];
  onRenameRecipientList: AppContentRuntime['censusEmail']['renameActiveRecipientList'];
  onDeleteRecipientList: AppContentRuntime['censusEmail']['deleteRecipientList'];
  recipientsSource: AppContentRuntime['censusEmail']['recipientsSource'];
  isRecipientsSyncing: AppContentRuntime['censusEmail']['isRecipientsSyncing'];
  recipientsSyncError: AppContentRuntime['censusEmail']['recipientsSyncError'];
  message: AppContentRuntime['censusEmail']['message'];
  onMessageChange: AppContentRuntime['censusEmail']['onMessageChange'];
  onResetMessage: AppContentRuntime['censusEmail']['onResetMessage'];
  date: string;
  nursesSignature: string;
  isAdminUser: AppContentRuntime['censusEmail']['isAdminUser'];
  testModeEnabled: AppContentRuntime['censusEmail']['testModeEnabled'];
  onTestModeChange: AppContentRuntime['censusEmail']['setTestModeEnabled'];
  testRecipient: AppContentRuntime['censusEmail']['testRecipient'];
  onTestRecipientChange: AppContentRuntime['censusEmail']['setTestRecipient'];
}

interface PatientSearchOverlayModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigateToDate?: (isoDate: string) => void;
}

export interface AppContentOverlayViews {
  CensusEmailConfigModal: React.ComponentType<CensusEmailOverlayModalProps>;
  GlobalPatientSearchModal: React.ComponentType<PatientSearchOverlayModalProps>;
  ReminderModal?: React.ComponentType;
}

const usePatientSearchShortcut = (togglePatientSearch: () => void): void => {
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
        event.preventDefault();
        togglePatientSearch();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [togglePatientSearch]);
};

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
  usePatientSearchShortcut(ui.patientSearchModal.toggle);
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
