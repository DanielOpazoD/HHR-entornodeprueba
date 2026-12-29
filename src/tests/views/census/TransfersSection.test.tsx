// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TransfersSection } from '@/features/census/components/TransfersSection';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestMovementActionsValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '../../factories/DataFactory';

describe('TransfersSection', () => {
  const mockOnUndo = vi.fn();
  const mockOnDelete = vi.fn();
  const mockConvertTransferToHomeDischarge = vi.fn();
  const mockConvertTransferToCma = vi.fn();
  const mockHandleEdit = vi.fn();
  const mockConfirm = vi.fn();
  const mockNotifyError = vi.fn();

  const mockTransfers = [
    DataFactory.createMockTransfer({
      id: 't1',
      bedName: 'R2',
      patientName: 'Jane Smith',
      receivingCenter: 'Hospital A',
      transferEscort: 'Nurse X',
    }),
  ];

  const clickTransferAction = (name: RegExp | string) => {
    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    const direct = screen.queryByRole('menuitem', { name });
    if (direct) {
      fireEvent.click(direct);
      return;
    }
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name }));
  };

  const renderSection = (
    options: {
      transfers?: DailyRecord['transfers'];
      hasRecord?: boolean;
    } = {}
  ) =>
    render(
      <CensusTestHarness
        ui={createCensusTestUIValue({ confirm: mockConfirm, error: mockNotifyError })}
        dailyRecord={
          options.hasRecord === false
            ? createCensusTestDailyRecordValue({ record: null })
            : createCensusTestDailyRecordValue({
                date: '2024-12-11',
                transfers: options.transfers ?? [],
              })
        }
        movementActions={createCensusTestMovementActionsValue({
          undoTransfer: mockOnUndo,
          deleteTransfer: mockOnDelete,
          convertTransferToHomeDischarge: mockConvertTransferToHomeDischarge,
          convertTransferToCma: mockConvertTransferToCma,
        })}
        actionCommands={{ handleEditTransfer: mockHandleEdit }}
      >
        <TransfersSection />
      </CensusTestHarness>
    );

  beforeEach(() => {
    vi.clearAllMocks();
    mockConfirm.mockResolvedValue(true);
  });

  it('renders empty message when no transfers', () => {
    renderSection();
    expect(screen.getByText('Sin registros para el día seleccionado.')).toBeInTheDocument();
  });

  it('renders transfer list and triggers actions', async () => {
    renderSection({ transfers: mockTransfers });

    expect(screen.getByText('Jane Smith')).toBeInTheDocument();
    expect(screen.getByText('R2')).toBeInTheDocument();
    expect(screen.getByText(content => content.includes('Nurse X'))).toBeInTheDocument();
    expect(screen.getByText('11-12-2024')).toBeInTheDocument();

    clickTransferAction(/deshacer/i);
    await waitFor(() => {
      expect(mockOnUndo).toHaveBeenCalledWith('t1');
    });

    clickTransferAction(/editar/i);
    expect(mockHandleEdit).toHaveBeenCalledWith(mockTransfers[0]);

    clickTransferAction(/eliminar registro/i);
    await waitFor(() => {
      expect(mockOnDelete).toHaveBeenCalledWith('t1');
    });
  });

  it('renders "Otro" receiving center and escort logic', () => {
    const customTransfers = [
      DataFactory.createMockTransfer({
        id: 't2',
        receivingCenter: 'Otro',
        receivingCenterOther: 'Custom Clinic',
        transferEscort: 'Medic Y',
        evacuationMethod: 'Ambulancia',
      }),
      DataFactory.createMockTransfer({
        id: 't3',
        receivingCenter: 'Hospital B',
        transferEscort: 'Medic Z',
        evacuationMethod: 'Aerocardal',
      }),
    ];
    renderSection({ transfers: customTransfers });

    expect(screen.getByText('Custom Clinic')).toBeInTheDocument();
    expect(screen.getByText('Hospital B')).toBeInTheDocument();

    // Escort should show for t2 (Ambulancia) but NOT for t3 (Aerocardal)
    expect(screen.getByText(/Acompaña: Medic Y/)).toBeInTheDocument();
    expect(screen.queryByText(/Acompaña: Medic Z/)).not.toBeInTheDocument();
  });

  it('offers both classification corrections for a transfer', async () => {
    renderSection({ transfers: mockTransfers });

    clickTransferAction(/convertir a alta domicilio/i);
    await waitFor(() => expect(mockConvertTransferToHomeDischarge).toHaveBeenCalledWith('t1'));

    clickTransferAction(/convertir a cma/i);
    await waitFor(() => expect(mockConvertTransferToCma).toHaveBeenCalledWith('t1'));
  });

  it('returns null when daily record movements slice is absent', () => {
    const { container } = renderSection({ hasRecord: false });
    expect(container.firstChild).toBeNull();
  });

  it('displays next-day date for madrugada transfer times', () => {
    renderSection({
      transfers: [
        DataFactory.createMockTransfer({
          id: 't-night',
          time: '02:00',
          patientName: 'Night Transfer',
        }),
      ],
    });
    expect(screen.getByText('12-12-2024')).toBeInTheDocument();
  });

  it('executes undo directly without confirm and blocks delete when confirmation is rejected', async () => {
    mockConfirm.mockResolvedValue(false);
    renderSection({ transfers: mockTransfers });

    clickTransferAction(/deshacer/i);

    await waitFor(() => {
      expect(mockOnUndo).toHaveBeenCalledTimes(1);
    });
    expect(mockConfirm).not.toHaveBeenCalled();

    clickTransferAction(/eliminar registro/i);

    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(1);
    });
    expect(mockOnDelete).not.toHaveBeenCalled();
  });

  it('shows error notification when delete confirm dialog fails', async () => {
    mockConfirm.mockRejectedValue(new Error('dialog failed'));
    renderSection({ transfers: mockTransfers });

    clickTransferAction(/eliminar registro/i);

    await waitFor(() => {
      expect(mockNotifyError).toHaveBeenCalledWith(
        'No se pudo eliminar traslado',
        expect.stringContaining('dialog failed')
      );
    });
    expect(mockOnDelete).not.toHaveBeenCalled();
  });

  it('shows a subtle pending-data indicator on incomplete transfer rows and exposes data-transfer-id', () => {
    const incomplete = DataFactory.createMockTransfer({
      id: 't-incomplete',
      bedName: 'H3C1',
      patientName: 'Paciente Pendiente',
      time: '',
      evacuationMethod: 'Avión Comercial',
      receivingCenter: 'Hospital Salvador',
      transferEscort: '',
    });
    const complete = DataFactory.createMockTransfer({
      id: 't-complete',
      bedName: 'H4C1',
      patientName: 'Paciente Completo',
      time: '14:00',
      evacuationMethod: 'Aerocardal',
      receivingCenter: 'Hospital Salvador',
      transferEscort: '',
    });
    const { container } = renderSection({ transfers: [incomplete, complete] });

    expect(container.querySelector('tr[data-transfer-id="t-incomplete"]')).not.toBeNull();
    expect(container.querySelector('tr[data-transfer-id="t-complete"]')).not.toBeNull();
    const indicators = screen.getAllByTestId('transfer-incomplete-indicator');
    expect(indicators).toHaveLength(1);
    expect(indicators[0]).toHaveTextContent('Falta: hora, acompañante');
  });
});
