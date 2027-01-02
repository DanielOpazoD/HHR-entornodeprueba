// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { CensusEmailPreSendModal } from '@/features/census/components/CensusEmailPreSendModal';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';

const mocks = vi.hoisted(() => ({
  record: null as DailyRecord | null,
  patchRecord: vi.fn(),
  saveAndUpdate: vi.fn(),
  addCMA: vi.fn(),
  addDischarge: vi.fn(),
}));

const DailyRecordWrapper = ({ children }: { children: React.ReactNode }) => (
  <DailyRecordProvider
    value={createCensusTestDailyRecordValue({
      record: mocks.record,
      overrides: {
        patchRecord: mocks.patchRecord,
        saveAndUpdate: mocks.saveAndUpdate,
      },
    })}
  >
    {children}
  </DailyRecordProvider>
);

vi.unmock('@/context/AuthContext');
const render = createAuthRender(
  createTestAuthValue({
    currentUser: { uid: 'doc-1', displayName: 'Dr. Prueba', email: 'doc@hospital.cl' },
  }),
  DailyRecordWrapper
);

vi.mock('@/features/census/hooks/useCMA', () => ({
  useCMA: () => ({ addCMA: mocks.addCMA }),
}));

vi.mock('@/features/census/hooks/usePatientDischarges', () => ({
  usePatientDischarges: () => ({ addDischarge: mocks.addDischarge }),
}));

const DATE = '2026-12-28';

describe('CensusEmailPreSendModal', () => {
  beforeEach(() => {
    mocks.patchRecord.mockReset().mockResolvedValue(undefined);
    mocks.saveAndUpdate.mockReset().mockResolvedValue(undefined);
    mocks.addCMA.mockReset().mockResolvedValue(true);
    mocks.addDischarge.mockReset().mockResolvedValue(true);
    mocks.record = DataFactory.createMockDailyRecord(DATE, {
      beds: {
        H1C1: DataFactory.createMockPatient('H1C1', {
          patientName: 'Paciente Doble Egreso',
          clinicalEpisodeId: 'ep-1',
          dischargeVerification: {
            medicalEpicrisis: 'confirmed',
            nursingEpicrisis: 'confirmed',
            encounterId: 'ep-1',
            registeredAt: '2026-12-28T16:30:00.000Z',
          },
        }),
        CMA_H2C1: DataFactory.createMockPatient('CMA_H2C1', {
          patientName: 'Paciente CMA Prueba',
          clinicalEpisodeId: 'ep-cma',
          pathology: 'Cirugía ambulatoria',
        }),
      },
    });
  });

  const renderModal = (onConfirm = vi.fn(), onCancel = vi.fn()) =>
    render(
      <CensusEmailPreSendModal
        isOpen
        date={DATE}
        review={{
          confirmationMessage: 'Confirmar',
          recipients: ['censo@hospital.cl'],
          testMode: false,
          repeat: false,
          onConfirm,
          onCancel,
        }}
      />
    );

  it('shows non-blocking Eloísa discharge alert and allows sending without blocking', () => {
    const onConfirm = vi.fn();
    renderModal(onConfirm);
    expect(screen.getByText(/Paciente Doble Egreso/)).toBeInTheDocument();
    expect(screen.getByText(/Paciente CMA Prueba/)).toBeInTheDocument();

    const confirmBtn = screen.getByRole('button', { name: 'Confirmar y enviar' });
    expect(confirmBtn).not.toBeDisabled();
    fireEvent.click(confirmBtn);
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('executes Egreso CMA (default, census-day locked) or Alta hospitalaria with chosen date and time from the alert', async () => {
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Fue dado de alta' }));
    const dateInput = screen.getByLabelText('Fecha de alta de Paciente CMA Prueba');
    expect(dateInput).toBeDisabled();
    expect(dateInput).toHaveValue('2026-12-28');
    const timeInput = screen.getByLabelText('Hora de alta de Paciente CMA Prueba');
    fireEvent.change(timeInput, { target: { value: '18:30' } });
    fireEvent.blur(timeInput);

    // Default option is Egreso CMA
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ejecutar alta' }));
    });
    expect(mocks.addCMA).toHaveBeenCalledWith(
      expect.objectContaining({
        patientName: 'Paciente CMA Prueba',
        originalBedId: 'CMA_H2C1',
        dischargeTime: '18:30',
      })
    );

    // Re-opening to test Alta hospitalaria unlocks date and calls addDischarge with date + time
    fireEvent.click(screen.getByRole('button', { name: 'Fue dado de alta' }));
    fireEvent.click(screen.getByRole('button', { name: 'Alta hospitalaria' }));
    const hospitalDateInput = screen.getByLabelText('Fecha de alta de Paciente CMA Prueba');
    expect(hospitalDateInput).toBeEnabled();
    fireEvent.change(hospitalDateInput, {
      target: { value: '2026-12-27' },
    });
    const timeInput2 = screen.getByLabelText('Hora de alta de Paciente CMA Prueba');
    fireEvent.change(timeInput2, { target: { value: '19:15' } });
    fireEvent.blur(timeInput2);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ejecutar alta' }));
    });
    expect(mocks.addDischarge).toHaveBeenCalledWith(
      'CMA_H2C1',
      expect.objectContaining({
        status: 'Vivo',
        type: 'Domicilio (Habitual)',
        time: '19:15',
        movementDate: '2026-12-27',
      })
    );
  });

  it('allows executing hospital discharge directly from the completed Eloísa discharges alert', async () => {
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Registrar alta' }));
    const timeInput = screen.getByLabelText('Hora de alta Eloísa de Paciente Doble Egreso');
    fireEvent.change(timeInput, { target: { value: '11:45' } });
    fireEvent.blur(timeInput);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar alta' }));
    });

    expect(mocks.addDischarge).toHaveBeenCalledWith(
      'H1C1',
      expect.objectContaining({
        status: 'Vivo',
        type: 'Domicilio (Habitual)',
        time: '11:45',
        movementDate: '2026-12-28',
      })
    );
  });

  it('awaits addCMA result (surfaces error on failure), preserves occupied cribs on maternal discharge, and excludes beds with orphan cribs', async () => {
    mocks.addCMA.mockResolvedValueOnce(false);
    mocks.record = DataFactory.createMockDailyRecord(DATE, {
      beds: {
        H1C1: DataFactory.createMockPatient('H1C1', {
          patientName: 'Madre Doble Egreso',
          clinicalEpisodeId: 'ep-m',
          dischargeVerification: {
            medicalEpicrisis: 'confirmed',
            nursingEpicrisis: 'confirmed',
            encounterId: 'ep-m',
          },
          clinicalCrib: DataFactory.createMockPatient('H1C1', {
            patientName: 'RN Activo',
            bedMode: 'Cuna',
          }),
        }),
        H2C1: DataFactory.createMockPatient('H2C1', {
          patientName: '',
          clinicalCrib: DataFactory.createMockPatient('H2C1', {
            patientName: 'RN Huérfano',
            bedMode: 'Cuna',
          }),
        }),
        CMA_H2C1: DataFactory.createMockPatient('CMA_H2C1', {
          patientName: 'Paciente CMA Fallido',
          clinicalEpisodeId: 'ep-cma-fail',
        }),
      },
    });
    renderModal();

    // 1) Failed addCMA shows alert and does NOT emit success banner
    fireEvent.click(screen.getByRole('button', { name: 'Fue dado de alta' }));
    const timeInput = screen.getByLabelText('Hora de alta de Paciente CMA Fallido');
    fireEvent.change(timeInput, { target: { value: '18:00' } });
    fireEvent.blur(timeInput);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Ejecutar alta' }));
    });
    expect(screen.getByRole('alert')).toHaveTextContent(/No se pudo registrar el egreso CMA/i);
    expect(screen.queryByRole('status')).toBeNull();

    // 2) H2C1 with occupied orphan crib is excluded from target regular beds
    fireEvent.click(screen.getByRole('button', { name: 'Permanece hospitalizado' }));
    const bedSelect = screen.getByLabelText(
      'Cama destino para Paciente CMA Fallido'
    ) as HTMLSelectElement;
    const optionValues = Array.from(bedSelect.options).map(option => option.value);
    expect(optionValues).not.toContain('H2C1');

    // 3) Mother with occupied crib (pending RN epicrisis) shows explicit warning and requires choice
    expect(screen.getByText(/Madre con alta · RN pendiente/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Registrar alta' }));
    const confirmBtn = screen.getByRole('button', { name: 'Confirmar alta' });
    expect(confirmBtn).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Solo madre (RN queda en censo)' }));
    expect(confirmBtn).not.toBeDisabled();
    const momTime = screen.getByLabelText('Hora de alta Eloísa de Madre Doble Egreso');
    fireEvent.change(momTime, { target: { value: '12:00' } });
    fireEvent.blur(momTime);
    await act(async () => {
      fireEvent.click(confirmBtn);
    });
    expect(mocks.addDischarge).toHaveBeenCalledWith(
      'H1C1',
      expect.objectContaining({
        dischargeTarget: 'mother',
      })
    );
  });

  it('offers Revisar alta conjunta with dischargeTarget both when mother and RN both have complete epicrises', async () => {
    mocks.record = DataFactory.createMockDailyRecord(DATE, {
      beds: {
        H1C1: DataFactory.createMockPatient('H1C1', {
          patientName: 'Madre Alta Conjunta',
          clinicalEpisodeId: 'ep-m-joint',
          dischargeVerification: {
            medicalEpicrisis: 'confirmed',
            nursingEpicrisis: 'confirmed',
            encounterId: 'ep-m-joint',
          },
          clinicalCrib: DataFactory.createMockPatient('H1C1', {
            patientName: 'RN Alta Conjunta',
            clinicalEpisodeId: 'ep-rn-joint',
            bedMode: 'Cuna',
            dischargeVerification: {
              medicalEpicrisis: 'confirmed',
              nursingEpicrisis: 'confirmed',
              encounterId: 'ep-rn-joint',
            },
          }),
        }),
      },
    });
    renderModal();

    fireEvent.click(screen.getByRole('button', { name: 'Revisar alta conjunta' }));
    const momTime = screen.getByLabelText('Hora de alta Eloísa de Madre Alta Conjunta');
    fireEvent.change(momTime, { target: { value: '14:00' } });
    fireEvent.blur(momTime);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Confirmar alta' }));
    });
    expect(mocks.addDischarge).toHaveBeenCalledWith(
      'H1C1',
      expect.objectContaining({
        dischargeTarget: 'both',
        cribStatus: 'Vivo',
        time: '14:00',
      })
    );
  });

  it('moves a staying CMA patient to a regular bed and sets the Gestión de Camas bed-change reminder', async () => {
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Permanece hospitalizado' }));
    const bedSelect = screen.getByLabelText('Cama destino para Paciente CMA Prueba');
    expect((bedSelect as HTMLSelectElement).value).toBe('H2C1');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pasar a hospitalización' }));
    });

    await waitFor(() => expect(mocks.patchRecord).toHaveBeenCalledOnce());
    const patch = mocks.patchRecord.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(patch['beds.H2C1']).toMatchObject({
      bedId: 'H2C1',
      patientName: 'Paciente CMA Prueba',
      bedReview: expect.objectContaining({
        confirmedBedId: 'H2C1',
        fromBedId: 'CMA_H2C1',
        episode: 'ep-cma',
      }),
    });
    expect(patch['beds.CMA_H2C1']).toMatchObject({
      bedId: 'CMA_H2C1',
      patientName: '',
    });
  });
});
