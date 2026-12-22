// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DischargesSection } from '@/features/census/components/DischargesSection';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestMovementActionsValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '../../factories/DataFactory';

describe('DischargesSection', () => {
  const mockOnUndo = vi.fn();
  const mockOnDelete = vi.fn();
  const mockConvertDischargeToCma = vi.fn();
  const mockConvertDischargeToTransfer = vi.fn();
  const mockHandleEdit = vi.fn();
  const mockConfirm = vi.fn();
  const mockNotifyError = vi.fn();

  const mockDischarges = [
    DataFactory.createMockDischarge({
      id: '1',
      bedName: 'R1',
      patientName: 'John Doe',
      dischargeType: 'Domicilio (Habitual)',
    }),
  ];

  const renderSection = (
    options: {
      discharges?: DailyRecord['discharges'];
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
                discharges: options.discharges ?? [],
              })
        }
        movementActions={createCensusTestMovementActionsValue({
          undoDischarge: mockOnUndo,
          deleteDischarge: mockOnDelete,
          convertDischargeToCma: mockConvertDischargeToCma,
          convertDischargeToTransfer: mockConvertDischargeToTransfer,
        })}
        actionCommands={{ handleEditDischarge: mockHandleEdit }}
      >
        <DischargesSection />
      </CensusTestHarness>
    );

  beforeEach(() => {
    vi.clearAllMocks();
    mockConfirm.mockResolvedValue(true);
  });

  it('renders empty message when no discharges', () => {
    renderSection();
    expect(screen.getByText('Sin registros para el día seleccionado.')).toBeInTheDocument();
  });

  it('renders discharge list and triggers actions', async () => {
    renderSection({ discharges: mockDischarges });

    expect(screen.getByText('John Doe')).toBeInTheDocument();
    expect(screen.getByText('R1')).toBeInTheDocument();
    expect(screen.getByText('11-12-2024')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /deshacer/i }));
    await waitFor(() => {
      expect(mockOnUndo).toHaveBeenCalledWith('1');
    });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /^editar$/i }));
    expect(mockHandleEdit).toHaveBeenCalledWith(mockDischarges[0]);

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /eliminar/i }));
    await waitFor(() => {
      expect(mockOnDelete).toHaveBeenCalledWith('1');
    });
  });

  it('converts a discharge into CMA from the shared actions menu', async () => {
    renderSection({ discharges: mockDischarges });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /convertir a cma/i }));

    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Convertir alta domicilio a CMA',
        })
      );
      expect(mockConvertDischargeToCma).toHaveBeenCalledWith('1');
    });
  });

  it('converts a home discharge into a transfer from the shared actions menu', async () => {
    renderSection({ discharges: mockDischarges });
    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /convertir a traslado/i }));

    await waitFor(() => {
      expect(mockConvertDischargeToTransfer).toHaveBeenCalledWith('1');
    });
  });

  it('executes undo directly, blocks delete when rejected, and ignores re-entrant click', async () => {
    let resolveUndo!: (value: boolean) => void;
    mockOnUndo.mockReturnValueOnce(
      new Promise<boolean>(resolve => {
        resolveUndo = resolve;
      })
    );
    mockConfirm.mockResolvedValue(false);
    renderSection({ discharges: mockDischarges });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /deshacer/i }));
    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /eliminar/i }));

    expect(mockOnUndo).toHaveBeenCalledTimes(1);
    expect(mockConfirm).not.toHaveBeenCalled();

    resolveUndo(true);
    await waitFor(() => {
      fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
      fireEvent.click(screen.getByRole('menuitem', { name: /eliminar/i }));
      expect(mockConfirm).toHaveBeenCalledTimes(1);
    });
    expect(mockOnDelete).not.toHaveBeenCalled();
  });

  it('shows error notification when delete confirm dialog fails', async () => {
    mockConfirm.mockRejectedValue(new Error('dialog failed'));
    renderSection({ discharges: mockDischarges });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /eliminar/i }));

    await waitFor(() => {
      expect(mockNotifyError).toHaveBeenCalledWith(
        'No se pudo eliminar alta',
        expect.stringContaining('dialog failed')
      );
    });
    expect(mockOnDelete).not.toHaveBeenCalled();
  });

  it('returns null when daily record movements slice is absent', () => {
    const { container } = renderSection({ hasRecord: false });
    expect(container.firstChild).toBeNull();
  });
});
