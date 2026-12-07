// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CensusModals } from '@/features/census/components/CensusModals';
import { useCensusModalsModel } from '@/features/census/hooks/useCensusModalsModel';

vi.mock('@/features/census/hooks/useCensusModalsModel', () => ({
  useCensusModalsModel: vi.fn(),
}));

const mountCounts = {
  staff: 0,
  bed: 0,
  moveCopy: 0,
  discharge: 0,
  transfer: 0,
};

vi.mock('@/features/census/components/staff-catalog/StaffManagerModal', () => ({
  StaffManagerModal: ({ role }: { role: string }) => {
    mountCounts.staff += 1;
    return <div data-testid={`staff-modal-${role}`} />;
  },
}));
vi.mock('@/features/census/components/bed-manager/BedManagerModal', () => ({
  BedManagerModal: () => {
    mountCounts.bed += 1;
    return <div data-testid="bed-modal" />;
  },
}));
vi.mock('@/features/census/components/movements/MoveCopyModal', () => ({
  MoveCopyModal: () => {
    mountCounts.moveCopy += 1;
    return <div data-testid="move-copy-modal" />;
  },
}));
vi.mock('@/features/census/components/movements/DischargeModal', () => ({
  DischargeModal: () => {
    mountCounts.discharge += 1;
    return <div data-testid="discharge-modal" />;
  },
}));
vi.mock('@/features/census/components/movements/TransferModal', () => ({
  TransferModal: () => {
    mountCounts.transfer += 1;
    return <div data-testid="transfer-modal" />;
  },
}));

const buildClosedModel = () => ({
  staffContext: {
    nursesList: [],
    nursesSaved: undefined,
    tensList: [],
    tensSaved: undefined,
    showNurseManager: false,
    setShowNurseManager: vi.fn(),
    showTensManager: false,
    setShowTensManager: vi.fn(),
  },
  actionModalProps: {
    moveCopyProps: { isOpen: false },
    dischargeProps: { isOpen: false },
    transferProps: { isOpen: false },
  },
});

describe('CensusModals', () => {
  beforeEach(() => {
    mountCounts.staff = 0;
    mountCounts.bed = 0;
    mountCounts.moveCopy = 0;
    mountCounts.discharge = 0;
    mountCounts.transfer = 0;
    vi.mocked(useCensusModalsModel).mockReturnValue(
      buildClosedModel() as unknown as ReturnType<typeof useCensusModalsModel>
    );
  });

  it('does not mount any modal while all modals are closed', () => {
    render(<CensusModals showBedManagerModal={false} onCloseBedManagerModal={vi.fn()} />);

    expect(mountCounts).toEqual({
      staff: 0,
      bed: 0,
      moveCopy: 0,
      discharge: 0,
      transfer: 0,
    });
  });

  it('mounts only the opened modal', () => {
    render(<CensusModals showBedManagerModal={true} onCloseBedManagerModal={vi.fn()} />);

    expect(screen.getByTestId('bed-modal')).toBeInTheDocument();
    expect(mountCounts).toEqual({
      staff: 0,
      bed: 1,
      moveCopy: 0,
      discharge: 0,
      transfer: 0,
    });
  });
});
