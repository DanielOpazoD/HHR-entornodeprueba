// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuth } from '@/context/AuthContext';
import { CensusTable } from '@/features/census/components/CensusTable';
import { usePatientRowModel } from '@/features/census/components/patient-row/usePatientRowModel';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
} from '@/tests/support/censusTestHarness';

// Real providers via CensusTestHarness; only cell contents and row bindings are stubbed.
vi.mock('@/features/census/hooks/useClinicalDocumentPresenceByBed', () => ({
  useClinicalDocumentPresenceByBed: vi.fn(() => ({})),
}));
vi.mock('@/features/census/hooks/usePendingBedClearIds', () => ({
  usePendingIntentionalClearTargets: vi.fn(() => ({
    bedIds: new Set<string>(),
    clinicalCribBedIds: new Set<string>(),
  })),
  usePendingClinicalCribCreates: vi.fn(() => new Map<string, unknown>()),
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('@/features/census/components/patient-row/usePatientRowModel', () => ({
  usePatientRowModel: vi.fn(),
}));
vi.mock('@/features/census/components/patient-row/PatientMainRowActionCell', () => ({
  PatientMainRowActionCell: () => <td />,
}));
vi.mock('@/features/census/components/patient-row/PatientBedConfig', () => ({
  PatientBedConfig: () => <td />,
}));
vi.mock('@/features/census/components/patient-row/PatientInputCells', () => ({
  PatientInputCells: () => <td />,
}));

describe('CensusTable rows', () => {
  const patient = DataFactory.createMockPatient('R1', { patientName: 'Paciente Sintético' });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(useAuth).mockReturnValue({
      currentUser: null,
      role: 'admin',
      isEditor: true,
    } as unknown as ReturnType<typeof useAuth>);
    vi.mocked(usePatientRowModel).mockImplementation(
      ({ bed, bedType, data, currentDateString }) =>
        ({
          mainRowProps: {
            bed,
            bedType,
            data,
            currentDateString,
            readOnly: false,
            isBlocked: false,
            isEmpty: false,
            hasCompanion: false,
            hasClinicalCrib: false,
            isCunaMode: false,
            indicators: { hasClinicalDocument: false, isNewAdmission: false },
            mainRowViewState: {
              canToggleBedType: true,
              rowClassName: 'row',
              rowActionsAvailability: {},
              showBlockedContent: false,
            },
            onChange: {},
          },
          subRowProps: {},
          modalsProps: {},
        }) as never
    );
  });

  it('cannot be dragged to another bed in an editable census', () => {
    render(
      <CensusTestHarness
        dailyRecord={createCensusTestDailyRecordValue({
          date: '2025-01-08',
          beds: { R1: patient },
        })}
      >
        <CensusTable currentDateString="2025-01-08" />
      </CensusTestHarness>
    );

    const patientRow = screen.getByTestId('patient-row');
    expect(patientRow).toHaveAttribute('data-bed-id', 'R1');
    const table = screen.getByTestId('census-table');
    expect(table.querySelectorAll('tbody tr').length).toBeGreaterThan(1);
    expect(table.querySelector('[draggable="true"]')).toBeNull();
    expect(table.querySelector('.cursor-grab, .active\\:cursor-grabbing')).toBeNull();
  });
});
