// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { CensusToolbarMenuTargetContext } from '@/context/CensusToolbarMenuTargetContext';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { StaffSelector } from '@/features/census/components/StaffSelector';
import { CensusStaffHeader } from '@/features/census/components/CensusStaffHeader';
import { CENSUS_TABLE_LAYER } from '@/features/census/components/censusLayers';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';
import { createStaffRender, createTestStaffValue } from '@/tests/support/staffTestContext';
import type { BedDefinition } from '@/types/domain/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

vi.unmock('@/context/StaffContext');

const staffModule = vi.hoisted(() => ({ loaded: false, pending: null as Promise<void> | null }));

vi.mock('@/features/census/components/StaffShiftDetailsModal', () => {
  staffModule.loaded = true;
  return {
    StaffShiftDetailsModal: (props: {
      role: string;
      recordDate: string;
      onClose: () => void;
      detail: unknown;
      onSave: (detail: unknown) => void;
    }) => {
      if (staffModule.pending) throw staffModule.pending;
      return (
        <div role="dialog" aria-label="Detalle de dotación">
          <span>
            {props.role} {props.recordDate}
          </span>
          <button onClick={props.onClose}>Cerrar detalle</button>
          <button onClick={() => props.onSave(props.detail)}>Guardar detalle</button>
        </div>
      );
    },
  };
});

const mockedUseDailyRecordStaffActions = vi.fn();
let currentRecord: DailyRecord | null = null;
let staffValue = createTestStaffValue({ nursesList: ['Nurse A'], tensList: ['Tens A'] });

const DailyRecordTestWrapper = ({ children }: { children: React.ReactNode }) => (
  <DailyRecordProvider value={createCensusTestDailyRecordValue({ record: currentRecord })}>
    {children}
  </DailyRecordProvider>
);

const render = createStaffRender(() => staffValue, DailyRecordTestWrapper);

vi.mock('@/features/census/hooks/useShiftStaffManagement', () => ({
  useCensusStaffActions: () => mockedUseDailyRecordStaffActions(),
}));

vi.mock('@/features/census/components/StaffSelector', () => ({
  StaffSelector: vi.fn(
    (props: {
      role: 'nurse' | 'tens';
      dayShift: string[];
      nightShift: string[];
      className?: string;
      onOpenDetailedStaffing?: () => void;
    }) => (
      <div data-testid={`${props.role}-selector`}>
        {props.onOpenDetailedStaffing && (
          <button onClick={props.onOpenDetailedStaffing}>
            {props.role === 'nurse' ? 'Detalle enfermería' : 'Detalle TENS'}
          </button>
        )}
        <span data-testid={`${props.role}-day`}>{JSON.stringify(props.dayShift)}</span>
        <span data-testid={`${props.role}-night`}>{JSON.stringify(props.nightShift)}</span>
        <span data-testid={`${props.role}-class`}>{props.className}</span>
      </div>
    )
  ),
}));

vi.mock('@/features/census/components/SummaryCard', () => ({
  CombinedSummaryCard: (props: {
    discharges: unknown[];
    transfers: unknown[];
    cmaCount: number;
    newAdmissions?: number;
  }) => (
    <div data-testid="summary-card">
      <span data-testid="summary-discharges">{props.discharges.length}</span>
      <span data-testid="summary-transfers">{props.transfers.length}</span>
      <span data-testid="summary-cma">{props.cmaCount}</span>
      <span data-testid="summary-admissions">{props.newAdmissions ?? 0}</span>
    </div>
  ),
}));

// Rayen census-import control mounts a hook that needs TanStack Query + repository
// providers. It is stubbed so this header test stays focused on staff read-model wiring.
vi.mock('@/features/rayen-import/RayenImportButton', () => ({
  RayenImportButton: () => <div data-testid="rayen-operations-bar" />,
}));

describe('CensusStaffHeader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedUseDailyRecordStaffActions.mockReturnValue({
      updateShiftStaff: vi.fn(),
      updateDetailedStaffing: vi.fn(),
    });
    currentRecord = DataFactory.createMockDailyRecord('2026-02-15', {
      nursesDayShift: ['Nurse A', 'Nurse B'],
      nursesNightShift: ['Nurse C', 'Nurse D'],
      tensDayShift: ['Tens A'],
      tensNightShift: ['Tens B'],
      discharges: [DataFactory.createMockDischarge({ id: 'd1' })],
      transfers: [DataFactory.createMockTransfer({ id: 't1' })],
      cma: [DataFactory.createMockCMA({ id: 'c1' }), DataFactory.createMockCMA({ id: 'c2' })],
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente 1',
          admissionDate: '2026-02-15',
          admissionTime: '10:00',
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: 'Paciente 2',
          admissionDate: '2026-02-16',
          admissionTime: '07:00',
        }),
        R3: DataFactory.createMockPatient('R3', {
          patientName: 'Paciente 3',
          admissionDate: '2026-02-16',
          admissionTime: '10:00',
        }),
      },
    });
    staffValue = createTestStaffValue({
      nursesList: ['Nurse A'],
      tensList: ['Tens A'],
    });
  });

  it('renders selectors and summary with normalized movement counts', async () => {
    render(<CensusStaffHeader stats={DataFactory.createMockStatistics()} />);

    expect(screen.getByTestId('rayen-operations-loading')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Cargando controles…')).toBeVisible();
    const logo = screen.getByRole('button', { name: 'Accesos a Eloísa' });
    fireEvent.click(logo.querySelector('img')!);
    const shortcuts = screen.getByRole('menu', { name: 'Accesos a Eloísa' });
    expect(shortcuts).toBeVisible();
    for (const name of ['Sincronizar', 'Dotación', 'Abrir historial de sincronización del día']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
    expect(screen.queryByRole('button', { name: 'Descargar extensión' })).not.toBeInTheDocument();
    expect(screen.getByTestId('nurse-selector')).toBeInTheDocument();
    expect(screen.getByTestId('tens-selector')).toBeInTheDocument();
    expect(screen.getByTestId('summary-card')).toBeInTheDocument();
    expect(screen.getByTestId('summary-discharges').textContent).toBe('1');
    expect(screen.getByTestId('summary-transfers').textContent).toBe('1');
    expect(screen.getByTestId('summary-cma').textContent).toBe('2');
    expect(screen.getByTestId('summary-admissions').textContent).toBe('2');
    const staffAndSync = screen.getByTestId('census-staff-and-sync');
    expect(staffAndSync).toContainElement(screen.getByTestId('nurse-selector'));
    expect(staffAndSync).toContainElement(screen.getByTestId('tens-selector'));
    // The Rayen control is loaded on demand, so it resolves after the first paint.
    expect(staffAndSync).toContainElement(await screen.findByTestId('rayen-operations-bar'));
    expect(screen.getAllByTestId('rayen-operations-bar')).toHaveLength(1);
    expect(screen.queryByTestId('rayen-operations-loading')).not.toBeInTheDocument();
    expect(screen.getByRole('menu', { name: 'Accesos a Eloísa' })).toBe(shortcuts);
    fireEvent.keyDown(shortcuts, { key: 'Escape' });
    expect(logo).toHaveFocus();
  });

  it('updates movement totals without rebuilding unchanged staffing selectors', () => {
    const { rerender } = render(<CensusStaffHeader stats={DataFactory.createMockStatistics()} />);
    vi.mocked(StaffSelector).mockClear();
    currentRecord = { ...currentRecord!, transfers: [] };
    rerender(<CensusStaffHeader stats={DataFactory.createMockStatistics()} />);
    expect(screen.getByTestId('summary-transfers')).toHaveTextContent('0');
    expect(StaffSelector).not.toHaveBeenCalled();
  });

  it('loads detail only on request, allows pending cancellation and binds it to the census date', async () => {
    const { rerender } = render(<CensusStaffHeader stats={null} />);
    expect(staffModule.loaded).toBe(false);
    let release!: () => void;
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    staffModule.pending = pending;
    fireEvent.click(screen.getByRole('button', { name: 'Detalle enfermería' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Cargando dotación');
    // El aviso de carga va por portal y en la capa modal: la cabecera lo recortaba y lo tapaba.
    const loadingDialog = screen.getByRole('dialog');
    expect(loadingDialog).toHaveStyle({ zIndex: String(LAYER_Z_INDEX.modal) });
    expect(loadingDialog.parentElement).toBe(document.body);
    rerender(<CensusStaffHeader stats={null} readOnly />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<CensusStaffHeader stats={null} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Detalle enfermería' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Cargando dotación');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar modal' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Detalle TENS' }));
    currentRecord = DataFactory.createMockDailyRecord('2026-02-16');
    rerender(<CensusStaffHeader stats={null} selectedDate="2026-02-16" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {
      staffModule.pending = null;
      release();
      await pending;
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Detalle TENS' }));
    expect(await screen.findByText('tens 2026-02-16')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar detalle' }));
    expect(mockedUseDailyRecordStaffActions().updateDetailedStaffing).toHaveBeenCalledTimes(1);
    expect(mockedUseDailyRecordStaffActions().updateShiftStaff).not.toHaveBeenCalled();
    rerender(<CensusStaffHeader stats={null} accessProfile="specialist" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<CensusStaffHeader stats={null} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<CensusStaffHeader stats={null} readOnly />);
    expect(screen.queryByRole('button', { name: 'Detalle TENS' })).not.toBeInTheDocument();
    rerender(<CensusStaffHeader stats={null} accessProfile="specialist" />);
    expect(screen.queryByRole('button', { name: 'Detalle enfermería' })).not.toBeInTheDocument();
  });

  it('passes readOnly class to selectors and hides summary when stats are null', () => {
    currentRecord = null;

    render(<CensusStaffHeader stats={null} readOnly={true} />);

    expect(screen.getByTestId('nurse-class').textContent).toContain(
      'pointer-events-none opacity-80'
    );
    expect(screen.getByTestId('tens-class').textContent).toContain(
      'pointer-events-none opacity-80'
    );
    expect(screen.getByTestId('nurse-day').textContent).toBe('[]');
    expect(screen.getByTestId('tens-night').textContent).toBe('[]');
    expect(screen.queryByTestId('summary-card')).not.toBeInTheDocument();
  });

  it('keeps specialty and scale controls out of the staffing toolbar', async () => {
    render(<CensusStaffHeader stats={DataFactory.createMockStatistics()} />);
    expect(await screen.findByTestId('rayen-operations-bar')).toBeInTheDocument();
    expect(screen.queryByTestId('census-attention-bar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('specialty-actions')).not.toBeInTheDocument();
  });

  it('offers the spreadsheet action directly from the selected census day', () => {
    const patient = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente para entrega',
      clinicalEpisodeId: 'episode-1',
    });
    currentRecord = DataFactory.createMockDailyRecord('2026-02-15', {
      beds: { R1: patient },
    });
    const renderMedicalHandoffAction = vi.fn(({ record, visibleBeds }) => (
      <button
        type="button"
        data-testid="medical-handoff-spreadsheet-button"
        data-date={record.date}
        data-row-count={String(visibleBeds.length)}
      >
        Crear planilla
      </button>
    ));

    const menuTarget = document.createElement('div');
    document.body.append(menuTarget);
    render(
      <CensusToolbarMenuTargetContext.Provider value={menuTarget}>
        <CensusStaffHeader
          stats={DataFactory.createMockStatistics()}
          visibleBeds={[{ id: 'R1', name: 'R1' } as BedDefinition]}
          renderMedicalHandoffAction={renderMedicalHandoffAction}
        />
      </CensusToolbarMenuTargetContext.Provider>
    );

    expect(screen.getByTestId('medical-handoff-spreadsheet-button')).toHaveAttribute(
      'data-date',
      '2026-02-15'
    );
    expect(screen.getByTestId('medical-handoff-spreadsheet-button')).toHaveAttribute(
      'data-row-count',
      '1'
    );
    expect(renderMedicalHandoffAction).toHaveBeenCalledWith(
      expect.objectContaining({
        record: expect.objectContaining({ date: '2026-02-15' }),
        visibleBeds: [expect.objectContaining({ id: 'R1' })],
      })
    );
    expect(menuTarget).toContainElement(screen.getByTestId('medical-handoff-spreadsheet-button'));
    menuTarget.remove();
  });

  it('elevates the header above the sticky table header when a staff selector tooltip anchor is hovered or focused', () => {
    const { container } = render(<CensusStaffHeader stats={DataFactory.createMockStatistics()} />);
    const header = container.querySelector('.census-staff-header');
    expect(header).toHaveClass(
      'has-[[data-staff-hint-anchor]:hover]:z-[var(--census-staff-hint-layer)]'
    );
    expect(header).toHaveClass(
      'has-[[data-staff-hint-anchor]:focus-within]:z-[var(--census-staff-hint-layer)]'
    );
    expect(header).toHaveClass('has-[[data-overlay-open]]:z-[var(--census-staff-overlay-layer)]');
    // Las dos elevaciones salen de la escalera de la tabla, por encima de su cabecera fija.
    const layerOf = (name: string): number =>
      Number((header as HTMLElement).style.getPropertyValue(name));
    expect(layerOf('--census-staff-hint-layer')).toBe(CENSUS_TABLE_LAYER.staffHeaderHint);
    expect(layerOf('--census-staff-overlay-layer')).toBe(CENSUS_TABLE_LAYER.staffHeaderOverlay);
    expect(CENSUS_TABLE_LAYER.staffHeaderHint).toBeGreaterThan(LAYER_Z_INDEX.censusHeader);
  });
});
