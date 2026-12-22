// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TransfersSection } from '@/features/census/components/TransfersSection';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestMovementActionsValue,
} from '@/tests/support/censusTestHarness';

vi.mock('@/hooks/useScrollLock', () => ({
  useScrollLock: () => {},
  default: () => {},
}));

describe('TransfersSection integration', () => {
  const undoTransfer = vi.fn().mockResolvedValue(undefined);
  const deleteTransfer = vi.fn().mockResolvedValue(undefined);
  const handleEditTransfer = vi.fn();
  const transferItem = DataFactory.createMockTransfer({
    id: 't-int-1',
    patientName: 'Paciente Integración Traslado',
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const clickTransferMenuAction = (name: string) => {
    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name }));
  };

  it('executes undo directly without a modal and keeps confirm dialog for destructive delete', async () => {
    undoTransfer.mockResolvedValue(true);
    render(
      <CensusTestHarness
        dailyRecord={createCensusTestDailyRecordValue({
          date: '2026-02-14',
          transfers: [transferItem],
        })}
        movementActions={createCensusTestMovementActionsValue({
          undoTransfer,
          deleteTransfer,
        })}
        actionCommands={{ handleEditTransfer }}
      >
        <TransfersSection />
      </CensusTestHarness>
    );

    clickTransferMenuAction('Deshacer (Restaurar a Cama)');
    expect(screen.queryByText('Deshacer traslado')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(undoTransfer).toHaveBeenCalledWith('t-int-1');
    });
    expect(await screen.findByText('Traslado deshecho')).toBeInTheDocument();

    clickTransferMenuAction('Editar');
    expect(handleEditTransfer).toHaveBeenCalledWith(transferItem);

    clickTransferMenuAction('Eliminar Registro');
    expect(await screen.findByText('Eliminar traslado')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => {
      expect(screen.queryByText('Eliminar traslado')).not.toBeInTheDocument();
    });
    expect(deleteTransfer).not.toHaveBeenCalled();

    clickTransferMenuAction('Eliminar Registro');
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar' }));
    await waitFor(() => {
      expect(deleteTransfer).toHaveBeenCalledWith('t-int-1');
    });
  });
});
