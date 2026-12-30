import React from 'react';
import { StaffManagerModal } from '@/features/census/components/staff-catalog/StaffManagerModal';
import {
  useCensusModalsModel,
  type CensusActionModalPropsModel,
} from '@/features/census/hooks/useCensusModalsModel';
import { MoveCopyModal } from '@/features/census/components/movements/MoveCopyModal';
import { DischargeModal } from '@/features/census/components/movements/DischargeModal';
import { TransferModal } from '@/features/census/components/movements/TransferModal';

interface CensusActionModalsProps {
  actionModalProps: CensusActionModalPropsModel;
}

const CensusActionModals: React.FC<CensusActionModalsProps> = ({ actionModalProps }) => (
  <>
    {actionModalProps.moveCopyProps.isOpen && <MoveCopyModal {...actionModalProps.moveCopyProps} />}
    {actionModalProps.dischargeProps.isOpen && (
      <DischargeModal {...actionModalProps.dischargeProps} />
    )}
    {actionModalProps.transferProps.isOpen && <TransferModal {...actionModalProps.transferProps} />}
  </>
);

export const CensusModals: React.FC = () => {
  const {
    staffContext: {
      nursesList,
      nursesSaved,
      tensList,
      tensSaved,
      showNurseManager,
      setShowNurseManager,
      showTensManager,
      setShowTensManager,
    },
    actionModalProps,
  } = useCensusModalsModel();

  return (
    <>
      {showNurseManager && (
        <StaffManagerModal
          role="nurse"
          isOpen={showNurseManager}
          onClose={() => setShowNurseManager(false)}
          staffList={nursesList}
          saved={nursesSaved}
        />
      )}

      {showTensManager && (
        <StaffManagerModal
          role="tens"
          isOpen={showTensManager}
          onClose={() => setShowTensManager(false)}
          staffList={tensList}
          saved={tensSaved}
        />
      )}

      <CensusActionModals actionModalProps={actionModalProps} />
    </>
  );
};
