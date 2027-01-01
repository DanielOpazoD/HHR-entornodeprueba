// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { DischargesSection } from '@/features/census/components/DischargesSection';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestMovementActionsValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';
import type { UserRole } from '@/types/authRoleTypes';

const access = vi.hoisted(() => ({ role: 'nurse_hospital' as UserRole, canPerformActions: true }));
vi.unmock('@/context/AuthContext');
const render = createAuthRender(() => createTestAuthValue({ role: access.role }));
vi.mock('@/hooks/useStabilityRules', () => ({
  useStabilityRules: () => ({ canPerformActions: access.canPerformActions }),
}));

const markClinicalEpisodeInvalid = vi.hoisted(() => vi.fn());
const cleanAndDescribePreviousDay = vi.hoisted(() => vi.fn());
vi.mock('@/features/census/controllers/invalidEpisodePreviousDayCleanup', () => ({
  cleanAndDescribePreviousDay,
}));
vi.mock('@/services/census/invalidClinicalEpisodeService', () => ({
  markClinicalEpisodeInvalid,
}));

vi.mock('@/hooks/useScrollLock', () => ({
  useScrollLock: () => {},
  default: () => {},
}));

describe('DischargesSection integration', () => {
  const undoDischarge = vi.fn().mockResolvedValue(undefined);
  const deleteDischarge = vi.fn().mockResolvedValue(undefined);
  const handleEditDischarge = vi.fn();
  const dischargeItem = DataFactory.createMockDischarge({
    id: 'd-int-1',
    patientName: 'Paciente Integración Alta',
  });

  const renderSection = (discharges: DailyRecord['discharges'] = [dischargeItem]) =>
    render(
      <CensusTestHarness
        dailyRecord={createCensusTestDailyRecordValue({
          date: '2026-02-14',
          discharges,
        })}
        movementActions={createCensusTestMovementActionsValue({
          undoDischarge,
          deleteDischarge,
        })}
        actionCommands={{ handleEditDischarge }}
      >
        <DischargesSection />
      </CensusTestHarness>
    );

  beforeEach(() => {
    vi.clearAllMocks();
    access.role = 'nurse_hospital';
    access.canPerformActions = true;
  });

  it('executes undo directly without a modal and keeps confirm dialog for destructive delete', async () => {
    undoDischarge.mockResolvedValue(true);
    renderSection();

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Deshacer (Restaurar a Cama)' }));
    expect(screen.queryByText('Deshacer alta')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(undoDischarge).toHaveBeenCalledWith('d-int-1');
    });
    expect(await screen.findByText('Alta deshecha')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Editar' }));
    expect(handleEditDischarge).toHaveBeenCalledWith(dischargeItem);

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Eliminar Registro' }));
    expect(await screen.findByText('Eliminar alta')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => {
      expect(screen.queryByText('Eliminar alta')).not.toBeInTheDocument();
    });
    expect(deleteDischarge).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Eliminar Registro' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Eliminar' }));
    await waitFor(() => {
      expect(deleteDischarge).toHaveBeenCalledWith('d-int-1');
    });
  });

  describe('paciente no válido', () => {
    const duplicate = DataFactory.createMockDischarge({
      id: 'd-dup',
      bedId: 'NEO1',
      patientName: 'Paciente Duplicada',
      clinicalEpisodeId: '900200',
    });

    const markFromMenu = async () => {
      renderSection([duplicate]);
      fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
      const moreButton = screen.queryByRole('button', { name: 'Más opciones' });
      if (moreButton) {
        fireEvent.click(moreButton);
      }
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Paciente no válido' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Sí, eliminar' }));
    };

    it('marks the episode and then removes its alta', async () => {
      markClinicalEpisodeInvalid.mockResolvedValue(undefined);
      cleanAndDescribePreviousDay.mockResolvedValue(null);

      await markFromMenu();

      await waitFor(() => expect(deleteDischarge).toHaveBeenCalledWith('d-dup'));
      expect(markClinicalEpisodeInvalid).toHaveBeenCalledWith({
        clinicalEpisodeId: '900200',
        censusDate: '2026-02-14',
        bedId: 'NEO1',
      });
    });

    it('also cleans the previous day and tells what is left to review', async () => {
      markClinicalEpisodeInvalid.mockResolvedValue(undefined);
      cleanAndDescribePreviousDay.mockResolvedValue('El 13-02-2026 está firmado y no se modificó.');

      await markFromMenu();

      await waitFor(() =>
        expect(cleanAndDescribePreviousDay).toHaveBeenCalledWith(
          expect.objectContaining({ censusDate: '2026-02-14', clinicalEpisodeId: '900200' })
        )
      );
      expect(
        await screen.findByText('El 13-02-2026 está firmado y no se modificó.')
      ).toBeInTheDocument();
    });

    it('keeps the alta when the mark cannot be saved', async () => {
      markClinicalEpisodeInvalid.mockRejectedValue(new Error('offline'));

      await markFromMenu();

      expect(await screen.findByText(/No se eliminó nada/)).toBeInTheDocument();
      expect(deleteDischarge).not.toHaveBeenCalled();
    });

    it.each([
      ['a role that cannot edit the census', () => (access.role = 'viewer')],
      ['a day closed to actions', () => (access.canPerformActions = false)],
    ])('is not offered on %s', async (_case, restrict) => {
      restrict();
      renderSection([duplicate]);
      fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
      await screen.findByRole('menuitem', { name: 'Editar' });

      expect(screen.queryByRole('menuitem', { name: 'Paciente no válido' })).toBeNull();
      expect(markClinicalEpisodeInvalid).not.toHaveBeenCalled();
    });

    it.each([
      ['without an Eloísa episode', undefined],
      // Two newborns saved as «RN» on the same day share this hash (W21-ID2).
      ['whose episode is a legacy hash', 'legacy_ep_l0nbd'],
    ])('is not offered for an alta %s', async (_case, clinicalEpisodeId) => {
      renderSection([{ ...dischargeItem, clinicalEpisodeId }]);
      fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
      await screen.findByRole('menuitem', { name: 'Editar' });

      expect(screen.queryByRole('menuitem', { name: 'Paciente no válido' })).toBeNull();
    });
  });
});
