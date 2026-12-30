// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CMASection } from '@/features/census/components/CMASection';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestMovementActionsValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';

describe('CMASection', () => {
  const deleteCMA = vi.fn();
  const undoCMA = vi.fn();
  const updateCMA = vi.fn();
  const convertCmaToHomeDischarge = vi.fn();
  const convertCmaToTransfer = vi.fn();
  const updatePatientMultiple = vi.fn();
  const confirm = vi.fn();
  const notifyError = vi.fn();

  const cmaItem = DataFactory.createMockCMA({
    id: 'cma-1',
    bedName: 'R1',
    patientName: 'Paciente CMA',
    dischargeTime: '12:00',
    originalBedId: 'R1',
    originalData: DataFactory.createMockPatient('R1', { patientName: 'Paciente CMA' }),
  });

  const renderSection = (
    options: {
      cma?: DailyRecord['cma'];
      hasRecord?: boolean;
    } = {}
  ) =>
    render(
      <CensusTestHarness
        ui={createCensusTestUIValue({ confirm, error: notifyError })}
        dailyRecord={
          options.hasRecord === false
            ? createCensusTestDailyRecordValue({ record: null })
            : createCensusTestDailyRecordValue({
                date: '2024-12-11',
                cma: options.cma ?? [],
                overrides: { updatePatientMultiple },
              })
        }
        movementActions={createCensusTestMovementActionsValue({
          deleteCMA,
          undoCMA,
          updateCMA,
          convertCmaToHomeDischarge,
          convertCmaToTransfer,
        })}
      >
        <CMASection />
      </CensusTestHarness>
    );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders empty state when there are no CMA records', () => {
    renderSection();
    expect(screen.getByText('Sin registros para el día seleccionado.')).toBeInTheDocument();
  });

  it('renders CMA title and subtitle without PMA or intervention-type classification', () => {
    renderSection({ cma: [cmaItem] });

    expect(screen.getByText('CMA')).toBeInTheDocument();
    expect(screen.getByText('Cirugía Mayor Ambulatoria')).toBeInTheDocument();
    expect(screen.queryByText(/Hospitalización Diurna/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/PMA/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Tipo Intervención/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText('12:00')).toBeInTheDocument();
    expect(screen.getByText('11-12-2024')).toBeInTheDocument();
  });

  it('saves CMA edit dialog changes including movementDate in one atomic update', async () => {
    renderSection({
      cma: [
        {
          ...cmaItem,
          diagnosis: 'Diagnóstico original',
          dischargeTime: '12:00',
        },
      ],
    });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /editar datos cma/i }));
    expect(screen.queryByLabelText(/Tipo/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Fecha'), {
      target: { value: '2024-12-10' },
    });
    expect(screen.getByText(/no aparecerá en el Excel del día/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Especialidad/i), {
      target: { value: 'Traumatología' },
    });
    fireEvent.change(screen.getByLabelText(/Diagnóstico de egreso/i), {
      target: { value: 'Diagnóstico actualizado CMA' },
    });
    fireEvent.click(screen.getByRole('button', { name: /guardar/i }));

    await waitFor(() => {
      expect(updateCMA).toHaveBeenCalledTimes(1);
      expect(updateCMA).toHaveBeenCalledWith('cma-1', {
        movementDate: '2024-12-10',
        dischargeTime: '12:00',
        specialty: 'Traumatología',
        diagnosis: 'Diagnóstico actualizado CMA',
      });
    });
  });

  it('restores and deletes CMA entry when undo is confirmed', async () => {
    confirm.mockResolvedValue(true);
    renderSection({ cma: [cmaItem] });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /deshacer/i }));

    await waitFor(() => {
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Deshacer Egreso CMA',
        })
      );
      expect(undoCMA).toHaveBeenCalledWith(cmaItem);
    });
  });

  it('shows informational dialog and skips restore when original data is missing', async () => {
    confirm.mockResolvedValue(true);
    renderSection({
      cma: [
        {
          ...cmaItem,
          originalBedId: undefined,
          originalData: undefined,
        },
      ],
    });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /deshacer/i }));

    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'No se puede deshacer',
      })
    );
    expect(updatePatientMultiple).not.toHaveBeenCalled();
    expect(deleteCMA).not.toHaveBeenCalled();
  });

  it('notifies error when undo confirmation fails and deletes only after confirmation', async () => {
    confirm.mockRejectedValueOnce(new Error('dialog failed')).mockResolvedValueOnce(true);
    renderSection({ cma: [cmaItem] });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /deshacer/i }));

    await waitFor(() => {
      expect(notifyError).toHaveBeenCalledWith(
        'No se pudo deshacer',
        expect.stringContaining('No se pudo confirmar el deshacer CMA')
      );
    });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /eliminar/i }));
    await waitFor(() => {
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Eliminar registro CMA',
          confirmText: 'Eliminar',
          variant: 'danger',
        })
      );
      expect(deleteCMA).toHaveBeenCalledWith('cma-1');
    });
  });

  it('converts CMA into home discharge from the shared actions menu', async () => {
    confirm.mockResolvedValue(true);
    renderSection({ cma: [cmaItem] });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /convertir a alta domicilio/i }));

    await waitFor(() => {
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Convertir CMA a alta domicilio',
        })
      );
      expect(convertCmaToHomeDischarge).toHaveBeenCalledWith('cma-1');
    });
  });

  it('returns null when daily record movements slice is absent', () => {
    const { container } = renderSection({ hasRecord: false });
    expect(container.firstChild).toBeNull();
  });

  it('converts CMA into transfer from the shared actions menu', async () => {
    confirm.mockResolvedValue(true);
    renderSection({ cma: [cmaItem] });

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /convertir a traslado/i }));

    await waitFor(() => expect(convertCmaToTransfer).toHaveBeenCalledWith('cma-1'));
  });
});
