// @vitest-environment jsdom
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAuth } from '@/context/AuthContext';
import { CensusTable } from '@/features/census/components/CensusTable';
import { useClinicalDerivedEpisodeGeneration } from '@/features/census/components/patient-row/clinicalDerivedDayContext';
import { useClinicalDocumentPresenceByBed } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '../../factories/DataFactory';

vi.mock('@/features/census/hooks/useClinicalDocumentPresenceByBed', () => ({
  useClinicalDocumentPresenceByBed: vi.fn(),
}));

vi.mock('@/features/census/hooks/usePendingBedClearIds', () => ({
  usePendingIntentionalClearTargets: vi.fn(() => ({
    bedIds: new Set<string>(),
    clinicalCribBedIds: new Set<string>(),
  })),
  usePendingClinicalCribCreates: vi.fn(() => new Map<string, unknown>()),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    role: 'viewer',
  })),
}));

const patientRowMock = vi.fn((_props: unknown) => <tr data-testid="patient-row" />);
vi.mock('@/features/census/components/PatientRow', () => ({
  PatientRow: (props: unknown) => patientRowMock(props),
}));

vi.mock('@/features/census/components/EmptyBedRow', () => ({
  EmptyBedRow: ({
    bed,
    onActivate,
  }: {
    bed: { id: string };
    onActivate: (bedId: string) => void;
  }) => (
    <tr data-testid="empty-bed-row" onClick={() => onActivate(bed.id)}>
      <td>{bed.id}</td>
    </tr>
  ),
}));

/** Renders which marker generation the census table hands to each row's episode. */
function GenerationProbeRow(props: unknown) {
  const { data } = props as { data?: { clinicalEpisodeId?: string } };
  const generation = useClinicalDerivedEpisodeGeneration(data?.clinicalEpisodeId);
  return (
    <tr
      data-testid="patient-row"
      data-episode={data?.clinicalEpisodeId}
      data-generation={generation ?? 'none'}
    />
  );
}

describe('CensusTable clinical indicators', () => {
  const renderTable = (options: { record?: DailyRecord; beds?: DailyRecord['beds'] } = {}) => {
    const dailyRecord = options.record
      ? createCensusTestDailyRecordValue({ record: options.record })
      : createCensusTestDailyRecordValue({
          date: '2025-01-08',
          beds: options.beds ?? {},
          activeExtraBeds: ['BOX1'],
        });

    return render(
      <CensusTestHarness dailyRecord={dailyRecord}>
        <CensusTable currentDateString="2025-01-08" />
      </CensusTestHarness>
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useClinicalDocumentPresenceByBed).mockReturnValue({});
    vi.useRealTimers();
    patientRowMock.mockClear();
    vi.mocked(useAuth).mockReturnValue({
      currentUser: null,
      role: 'viewer',
      isLoading: false,
      isAuthenticated: false,
      isEditor: false,
      isViewer: true,
      isFirebaseConnected: true,
      signOut: vi.fn(),
    } as unknown as ReturnType<typeof useAuth>);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should disable clinical document presence lookup for non-clinical roles', () => {
    renderTable();

    expect(useClinicalDocumentPresenceByBed).toHaveBeenCalledWith(
      expect.objectContaining({
        unifiedRows: expect.any(Array),
        enabled: false,
      })
    );
  });

  it('should defer clinical document presence lookup for clinical roles until after initial table paint', async () => {
    vi.useFakeTimers();
    vi.mocked(useAuth).mockReturnValue({
      currentUser: null,
      role: 'nurse_hospital',
      isLoading: false,
      isAuthenticated: false,
      isEditor: true,
      isViewer: false,
      isFirebaseConnected: true,
      remoteSyncStatus: 'ready',
      signOut: vi.fn(),
    } as unknown as ReturnType<typeof useAuth>);

    renderTable();

    expect(useClinicalDocumentPresenceByBed).toHaveBeenLastCalledWith(
      expect.objectContaining({
        unifiedRows: expect.any(Array),
        enabled: false,
      })
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(useClinicalDocumentPresenceByBed).toHaveBeenLastCalledWith(
      expect.objectContaining({
        unifiedRows: expect.any(Array),
        enabled: true,
      })
    );
  });

  it('passes the document count and admission data to the main row', () => {
    const patient = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente indicador',
      rut: '11.111.111-1',
      admissionDate: '2025-01-09',
      admissionTime: '07:30',
    });

    vi.mocked(useAuth).mockReturnValue({
      currentUser: null,
      role: 'nurse_hospital',
      isLoading: false,
      isAuthenticated: false,
      isEditor: true,
      isViewer: false,
      isFirebaseConnected: true,
      remoteSyncStatus: 'ready',
      signOut: vi.fn(),
    } as unknown as ReturnType<typeof useAuth>);
    vi.mocked(useClinicalDocumentPresenceByBed).mockReturnValue({ R1: 2 });

    renderTable({ beds: { R1: patient } });

    expect(patientRowMock).toHaveBeenCalledWith(
      expect.objectContaining({
        bed: expect.objectContaining({ id: 'R1' }),
        clinicalDocumentCount: 2,
        data: expect.objectContaining({ admissionDate: '2025-01-09', admissionTime: '07:30' }),
        currentDateString: '2025-01-08',
      })
    );
  });

  describe('split-day marker for the vitals window (D10)', () => {
    const GENERATION = 'gen_synthetic_a';
    const beds = {
      R1: DataFactory.createMockPatient('R1', { clinicalEpisodeId: 'ep_single' }),
      R2: DataFactory.createMockPatient('R2', { clinicalEpisodeId: 'ep_repeated' }),
      R3: DataFactory.createMockPatient('R3', { clinicalEpisodeId: 'ep_repeated' }),
    };
    const renderWithRecord = (date: string, marked: boolean) => {
      const record = DataFactory.createMockDailyRecord(date, {
        beds,
        ...(marked ? { clinicalDerivedLayout: { version: 1, generation: GENERATION } } : {}),
      });
      patientRowMock.mockImplementation(GenerationProbeRow);
      const { container, unmount } = renderTable({ record });
      const generations = Object.fromEntries(
        [...container.querySelectorAll('[data-testid="patient-row"]')].map(row => [
          row.getAttribute('data-episode'),
          row.getAttribute('data-generation'),
        ])
      );
      unmount();
      return generations;
    };

    afterEach(() => {
      patientRowMock.mockImplementation(() => <tr data-testid="patient-row" />);
    });

    it("hands the marked day's generation to rows, except to an episode active twice", () => {
      expect(renderWithRecord('2025-01-08', true)).toEqual({
        ep_single: GENERATION,
        ep_repeated: 'none',
      });
    });

    it('hands nothing on an unmarked day or for a record of another date', () => {
      expect(renderWithRecord('2025-01-08', false)).toEqual({
        ep_single: 'none',
        ep_repeated: 'none',
      });
      expect(renderWithRecord('2025-01-07', true)).toMatchObject({ ep_single: 'none' });
    });
  });
});
