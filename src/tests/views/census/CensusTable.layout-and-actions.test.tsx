// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { REGULAR_BEDS } from '@/constants/beds';
import { useAuth } from '@/context/AuthContext';
import { CensusToolbarMenuTargetContext } from '@/context/CensusToolbarMenuTargetContext';
import type { TableConfigContextType } from '@/context/TableConfigContext';
import { CensusTable } from '@/features/census/components/CensusTable';
import {
  ensureDailyRecordRemoteFreshness,
  getDailyRecordFreshnessStatus,
  markDailyRecordTabHidden,
  markDailyRecordTabVisible,
  resetDailyRecordFreshnessGateForTests,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import {
  getFirestoreSyncState,
  setFirestoreEnabled,
  setFirestoreSyncState,
} from '@/services/repositories/repositoryConfig';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestTableConfigValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import { createTestQueryClient } from '@/tests/utils/queryClientTestUtils';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '../../factories/DataFactory';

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

vi.mock('@/context/AuthContext', () => ({
  useAuth: vi.fn(() => ({
    role: 'viewer',
  })),
}));

const patientRowMock = vi.fn((props: { bed?: { id?: string } }) => (
  <tr data-testid="patient-row" data-bed-id={props.bed?.id} />
));
vi.mock('@/features/census/components/PatientRow', () => ({
  PatientRow: (props: { bed?: { id?: string } }) => patientRowMock(props),
}));

vi.mock('@/features/census/components/EmptyBedRow', () => ({
  EmptyBedRow: ({
    bed,
    onActivate,
  }: {
    bed: { id: string };
    onActivate: (bedId: string) => void;
  }) => (
    <tr data-testid="empty-bed-row">
      <td>{bed.id}</td>
      <td>
        <button
          type="button"
          data-testid={`empty-bed-button-${bed.id}`}
          onClick={() => onActivate(bed.id)}
        >
          Agregar paciente
        </button>
      </td>
    </tr>
  ),
}));

vi.mock('@/features/census/components/demographics/DemographicsModal', () => ({
  DemographicsModal: ({
    isOpen,
    onClose,
    onEmptySave,
    onSave,
  }: {
    isOpen: boolean;
    onClose: () => void;
    onEmptySave?: () => void;
    onSave: (payload: Record<string, unknown>) => void;
  }) =>
    isOpen ? (
      <div data-testid="empty-bed-demographics-modal">
        <button type="button" onClick={onClose}>
          Cancelar
        </button>
        <button type="button" onClick={() => onEmptySave?.()}>
          Guardar Vacío
        </button>
        <button type="button" onClick={() => onSave({ patientName: 'Nuevo Paciente' })}>
          Guardar Paciente
        </button>
      </div>
    ) : null,
}));

vi.mock('@/features/census/components/ResizableHeader', () => ({
  ResizableHeader: ({
    children,
    className,
    onResize,
  }: {
    children: React.ReactNode;
    className?: string;
    onResize?: (width: number) => void;
  }) => (
    <th className={className}>
      <span
        role="button"
        tabIndex={0}
        data-testid={`resize-${String(children)}`}
        onClick={() => onResize?.(120)}
        onKeyDown={() => onResize?.(120)}
      >
        {children}
      </span>
    </th>
  ),
}));

describe('CensusTable layout and actions', () => {
  const mockDate = '2025-01-08';
  const mockConfirm = vi.fn();
  const mockHandleRowAction = vi.fn();
  const mockUpdateColumnWidth = vi.fn();
  const mockResetDay = vi.fn();
  const mockUpdatePatientMultiple = vi.fn();
  const mockMoveOrCopyPatient = vi.fn();

  const renderTable = (
    options: {
      beds?: DailyRecord['beds'];
      tableConfig?: TableConfigContextType;
      scoresAction?: React.ReactNode;
      menuTarget?: HTMLElement;
    } = {}
  ) => {
    const ui = createCensusTestUIValue({ confirm: mockConfirm });
    const tableConfig =
      options.tableConfig ??
      createCensusTestTableConfigValue({ updateColumnWidth: mockUpdateColumnWidth });
    const dailyRecord = createCensusTestDailyRecordValue({
      date: mockDate,
      beds: options.beds ?? {},
      activeExtraBeds: ['E1'],
      overrides: {
        resetDay: mockResetDay,
        updatePatientMultiple: mockUpdatePatientMultiple,
        moveOrCopyPatient: mockMoveOrCopyPatient,
      },
    });
    const table = <CensusTable currentDateString={mockDate} scoresAction={options.scoresAction} />;

    return render(
      <CensusTestHarness
        ui={ui}
        tableConfig={tableConfig}
        dailyRecord={dailyRecord}
        actionCommands={{ handleRowAction: mockHandleRowAction }}
      >
        {options.menuTarget ? (
          <CensusToolbarMenuTargetContext.Provider value={options.menuTarget}>
            {table}
          </CensusToolbarMenuTargetContext.Provider>
        ) : (
          table
        )}
      </CensusTestHarness>
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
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

  it('offers admissions in regular beds and omits retired empty beds even when previously enabled', () => {
    renderTable();

    const emptyRows = screen.getAllByTestId('empty-bed-row');
    expect(emptyRows).toHaveLength(REGULAR_BEDS.length);
    expect(screen.queryByText('E1')).not.toBeInTheDocument();
    expect(screen.queryByText('E2')).not.toBeInTheDocument();
  });

  it('keeps the census visible without an updating banner when a remote check is pending', async () => {
    const previousSyncState = getFirestoreSyncState();
    const queryClient = createTestQueryClient();
    try {
      setFirestoreEnabled(true);
      resetDailyRecordFreshnessGateForTests();
      markDailyRecordTabHidden(0);
      markDailyRecordTabVisible(6 * 60 * 1000);
      await expect(
        ensureDailyRecordRemoteFreshness({
          date: mockDate,
          queryClient,
          queryFn: async () => {
            throw new Error('Fallo sintético de comprobación');
          },
          reason: 'clinical_patch',
          now: 6 * 60 * 1000,
        })
      ).rejects.toThrow('Fallo sintético de comprobación');
      expect(getDailyRecordFreshnessStatus(mockDate)).toBe('blocked_until_remote_check');

      renderTable();

      expect(screen.getByTestId('census-table-shell')).toBeVisible();
      expect(screen.queryByText(/Estamos actualizando los datos/)).not.toBeInTheDocument();
    } finally {
      act(() => {
        resetDailyRecordFreshnessGateForTests();
        setFirestoreSyncState(previousSyncState);
      });
      queryClient.clear();
    }
  });

  it('should handle "Clear All" with confirmation', async () => {
    mockConfirm.mockResolvedValue(true);
    vi.mocked(useAuth).mockReturnValue({
      currentUser: null,
      role: 'admin',
      isLoading: false,
      isAuthenticated: false,
      isEditor: true,
      isViewer: false,
      isFirebaseConnected: true,
      signOut: vi.fn(),
    } as unknown as ReturnType<typeof useAuth>);

    // The action lives in the date-bar «⋯» menu; the table corner opens the clinical explorer.
    const menu = document.createElement('div');
    document.body.appendChild(menu);
    renderTable({ menuTarget: menu });

    await act(async () => {
      fireEvent.click(within(menu).getByRole('button', { name: 'Limpiar datos del día' }));
    });
    menu.remove();

    expect(mockConfirm).toHaveBeenCalled();
    expect(mockResetDay).toHaveBeenCalled();
  });

  it('applies the admin choice to hide Braden and Downton and their reapplication shortcut', () => {
    const baseTableConfig = createCensusTestTableConfigValue({
      updateColumnWidth: mockUpdateColumnWidth,
    });
    renderTable({
      tableConfig: {
        ...baseTableConfig,
        config: { ...baseTableConfig.config, nursingScalesVisible: false },
      },
      scoresAction: <span>Atajo de reaplicación</span>,
    });
    expect(screen.getByText('Scores')).toBeInTheDocument();
    expect(screen.queryByText('Atajo de reaplicación')).toBeNull();
  });

  it('scrolls by keyboard only when the table region itself is focused', () => {
    renderTable();
    const region = screen.getByRole('region', { name: 'Censo de pacientes, tabla desplazable' });
    const scrollBy = vi.fn();
    region.scrollBy = scrollBy;
    expect(region).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(region, { key: 'ArrowRight' });
    fireEvent.keyDown(region, { key: 'ArrowLeft' });
    expect(scrollBy.mock.calls).toEqual([[{ left: 240 }], [{ left: -240 }]]);
    fireEvent.keyDown(screen.getByTestId('census-table'), { key: 'ArrowRight' });
    fireEvent.keyDown(region, { key: 'Enter' });
    expect(scrollBy).toHaveBeenCalledTimes(2);
  });

  it('should render clinical crib as separate rows', () => {
    const mainPatient = DataFactory.createMockPatient('R1', {
      patientName: 'Mother',
      rut: '11.111.111-1',
    });
    mainPatient.clinicalCrib = DataFactory.createMockPatient('R1-crib', {
      patientName: 'Baby',
      rut: '1-1',
    });

    renderTable({ beds: { R1: mainPatient } });
    expect(screen.getAllByTestId('patient-row')).toHaveLength(2);
  });

  it('should handle column resize', () => {
    renderTable();
    fireEvent.click(screen.getByTestId('resize-Cama'));
    expect(mockUpdateColumnWidth).toHaveBeenCalledWith('bed', 120);
  });

  it('should open demographics modal from the empty-bed add button', async () => {
    renderTable();

    fireEvent.click(screen.getByTestId('empty-bed-button-R2'));

    expect(
      await screen.findByTestId('empty-bed-demographics-modal', {}, { timeout: 10000 })
    ).toBeInTheDocument();
    expect(mockUpdatePatientMultiple).not.toHaveBeenCalled();
  });

  it('should close the empty-bed demographics modal on cancel without persisting data', async () => {
    renderTable();

    fireEvent.click(screen.getByTestId('empty-bed-button-R2'));
    fireEvent.click(await screen.findByText('Cancelar', {}, { timeout: 10000 }));

    expect(screen.queryByTestId('empty-bed-demographics-modal')).not.toBeInTheDocument();
    expect(mockUpdatePatientMultiple).not.toHaveBeenCalled();
  });

  it('should close the empty-bed demographics modal on empty save without persisting data', async () => {
    renderTable();

    fireEvent.click(screen.getByTestId('empty-bed-button-R2'));
    fireEvent.click(await screen.findByText('Guardar Vacío', {}, { timeout: 10000 }));

    expect(screen.queryByTestId('empty-bed-demographics-modal')).not.toBeInTheDocument();
    expect(mockUpdatePatientMultiple).not.toHaveBeenCalled();
  });

  it('should persist demographics only when the empty-bed modal saves meaningful identity data', async () => {
    renderTable();

    fireEvent.click(screen.getByTestId('empty-bed-button-R2'));
    fireEvent.click(await screen.findByText('Guardar Paciente', {}, { timeout: 10000 }));

    expect(mockUpdatePatientMultiple).toHaveBeenCalledWith('R2', {
      patientName: 'Nuevo Paciente',
    });
    expect(screen.queryByTestId('empty-bed-demographics-modal')).not.toBeInTheDocument();
  });

  it('moves keyboard focus across occupied bed rows with Alt+ArrowDown and Alt+ArrowUp', () => {
    renderTable({
      beds: {
        R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente Uno' }),
        R2: DataFactory.createMockPatient('R2', { patientName: 'Paciente Dos' }),
      },
    });

    const rows = screen.getAllByTestId('patient-row');
    expect(rows[0]).toHaveAttribute('data-bed-id', 'R1');
    expect(rows[1]).toHaveAttribute('data-bed-id', 'R2');

    fireEvent.keyDown(document.body, { key: 'ArrowDown', altKey: true });
    expect(rows[0]).toHaveFocus();

    fireEvent.keyDown(rows[0], { key: 'ArrowDown', altKey: true });
    expect(rows[1]).toHaveFocus();

    fireEvent.keyDown(rows[1], { key: 'ArrowUp', altKey: true });
    expect(rows[0]).toHaveFocus();
  });
});
