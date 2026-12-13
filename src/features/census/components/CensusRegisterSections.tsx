import React, { Suspense } from 'react';
import { SectionErrorBoundary } from '@/components/shared/SectionErrorBoundary';
import { CMASection } from '@/features/census/components/CMASection';
import { DischargesSection } from '@/features/census/components/DischargesSection';
import { TransfersSection } from '@/features/census/components/TransfersSection';
import { useCensusMovementData } from '@/features/census/hooks/useCensusMovementData';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useCensusActionState } from '@/features/census/context/censusActionContexts';
import { useStaffContext } from '@/context/StaffContext';

const LazyCensusModals = lazyWithRetry(() =>
  import('@/features/census/components/CensusModals').then(module => ({
    default: module.CensusModals,
  }))
);

interface CensusRegisterSectionsProps {
  readOnly: boolean;
  showBedManagerModal: boolean;
  onCloseBedManagerModal: () => void;
  accessProfile: CensusAccessProfile;
}

const movementSections = [
  { id: 'discharges', name: 'Altas del Día', Section: DischargesSection },
  { id: 'transfers', name: 'Traslados del Día', Section: TransfersSection },
  { id: 'cma', name: 'Cirugía Mayor Ambulatoria', Section: CMASection },
] as const;

const CensusMovementRegisterSections = () => {
  const movements = useCensusMovementData();
  const ordered = [
    ...movementSections.filter(({ id }) => movements[id]?.length),
    ...movementSections.filter(({ id }) => !movements[id]?.length),
  ];
  return (
    <>
      {ordered.map(({ id, name, Section }) => (
        <SectionErrorBoundary key={id} sectionName={name} fallbackHeight="100px">
          <Section />
        </SectionErrorBoundary>
      ))}
    </>
  );
};

const ActiveCensusModals = (props: React.ComponentProps<typeof LazyCensusModals>) => {
  const { actionState, dischargeState, transferState } = useCensusActionState();
  const { showNurseManager, showTensManager } = useStaffContext();
  const active =
    props.showBedManagerModal ||
    showNurseManager ||
    showTensManager ||
    actionState.type !== null ||
    dischargeState.isOpen ||
    transferState.isOpen;
  return active ? (
    <Suspense fallback={null}>
      <LazyCensusModals {...props} />
    </Suspense>
  ) : null;
};

export const CensusRegisterSections = React.memo(function CensusRegisterSections({
  readOnly,
  accessProfile,
  ...modalProps
}: CensusRegisterSectionsProps) {
  if (isSpecialistCensusAccessProfile(accessProfile)) return null;
  return (
    <>
      <CensusMovementRegisterSections />
      {!readOnly && <ActiveCensusModals {...modalProps} />}
    </>
  );
});
