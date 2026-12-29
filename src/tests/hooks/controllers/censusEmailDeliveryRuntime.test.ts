import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { deliverCensusEmail } from '@/features/census/email/controllers/censusEmailDeliveryRuntime';
import { DataFactory } from '@/tests/factories/DataFactory';

const executeSend = vi.hoisted(() => vi.fn());
vi.mock(
  import('@/features/census/email/use-cases/sendCensusEmailUseCases'),
  async importOriginal => ({
    ...(await importOriginal()),
    executeSendCensusEmail: executeSend,
  })
);

const createParams = () => ({
  record: null,
  currentDateString: '2026-07-04',
  nurseSignature: 'Enfermera sintética',
  selectedYear: 2026,
  selectedMonth: 6,
  selectedDay: 4,
  recipients: ['synthetic@example.com'],
  message: 'Censo sintético',
  testModeEnabled: false,
  testRecipient: '',
  isAdminUser: true,
  setStatus: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
  warning: vi.fn(),
  error: vi.fn(),
  latestContext: { current: { record: null, currentDateString: '2026-07-04' } },
});

describe('census email delivery runtime', () => {
  beforeEach(() => vi.clearAllMocks());

  it('stops before confirmation rather than delivering to part of the list', async () => {
    const params = createParams();
    params.recipients.push('invalid;@example.invalid');
    await deliverCensusEmail(params);
    expect(params.confirm).not.toHaveBeenCalled();
    expect(executeSend).not.toHaveBeenCalled();
    expect(params.warning).toHaveBeenCalledWith(
      'Revisa los destinatarios',
      expect.stringContaining('inválidos')
    );
  });

  it('preserves cancellation without sending', async () => {
    const params = createParams();
    params.confirm.mockResolvedValue(false);
    await deliverCensusEmail(params);
    expect(executeSend).not.toHaveBeenCalled();
    expect(params.setStatus).not.toHaveBeenCalled();
  });

  it.each(['confirmación', 'envío'])(
    'descarta respuestas de otra sesión en la fase de %s',
    async stage => {
      const params = createParams();
      try {
        if (stage === 'confirmación') {
          params.confirm.mockImplementationOnce(async () => {
            setSessionGeneration('synthetic-next');
            return true;
          });
        } else {
          executeSend.mockImplementationOnce(async () => {
            setSessionGeneration('synthetic-next');
            return {
              status: 'failed',
              issues: [{ code: 'delivery_unconfirmed', message: 'Sin respuesta' }],
            };
          });
        }
        await deliverCensusEmail(params);
        expect(executeSend).toHaveBeenCalledTimes(stage === 'confirmación' ? 0 : 1);
        expect(params.setStatus.mock.calls).toEqual(stage === 'confirmación' ? [] : [['loading']]);
        expect(params.warning).not.toHaveBeenCalled();
        expect(params.error).not.toHaveBeenCalled();
        params.confirm.mockResolvedValueOnce(false);
        await deliverCensusEmail(params);
        expect(params.confirm).toHaveBeenLastCalledWith(
          expect.objectContaining({ confirmText: 'Aceptar' })
        );
      } finally {
        setSessionGeneration(null);
      }
    }
  );

  it('blocks a date change while confirming', async () => {
    const params = createParams();
    params.latestContext.current = { record: null, currentDateString: '2026-07-05' };
    await deliverCensusEmail(params);
    expect(executeSend).not.toHaveBeenCalled();
    expect(params.setStatus).toHaveBeenCalledWith('error', expect.any(String));
    expect(params.warning).toHaveBeenCalledWith(
      'Envío bloqueado',
      expect.stringContaining('cambió de fecha')
    );
  });

  it('requires an explicit resend after a lost receipt, until delivery is confirmed', async () => {
    const params = createParams();
    executeSend
      .mockResolvedValueOnce({
        status: 'failed',
        issues: [{ code: 'delivery_unconfirmed', message: 'Sin respuesta' }],
      })
      .mockResolvedValue({ status: 'success', issues: [] });
    await deliverCensusEmail(params);
    params.confirm.mockResolvedValueOnce(false);
    await deliverCensusEmail(params);
    expect(params.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirmText: 'Ya revisé, reenviar' })
    );
    expect(executeSend).toHaveBeenCalledTimes(1);
    await deliverCensusEmail(params);
    expect(params.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirmText: 'Ya revisé, reenviar' })
    );
    params.confirm.mockResolvedValueOnce(false);
    await deliverCensusEmail(params);
    expect(params.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirmText: 'Aceptar' })
    );
    expect(executeSend).toHaveBeenCalledTimes(2);
  });

  it('presents a delivery failure without reporting success', async () => {
    executeSend.mockResolvedValue({ status: 'failed', issues: [{ message: 'Fallo sintético' }] });
    const params = createParams();
    await deliverCensusEmail(params);
    expect(executeSend).toHaveBeenCalledWith(
      expect.objectContaining({ currentDateString: '2026-07-04' })
    );
    expect(params.setStatus.mock.calls).toEqual([['loading'], ['error', 'Fallo sintético']]);
    expect(params.error).toHaveBeenCalledWith('Error al enviar', 'Fallo sintético');
  });

  it('reports a successful delivery without warnings', async () => {
    executeSend.mockResolvedValueOnce({ status: 'success', issues: [] });
    const params = createParams();
    await deliverCensusEmail(params);
    expect(params.setStatus.mock.calls).toEqual([['loading'], ['success']]);
    expect(params.warning).not.toHaveBeenCalled();
    expect(params.error).not.toHaveBeenCalled();
  });
  it.each(['partial', 'degraded'])(
    'keeps %s delivery successful and shows the safe warning',
    async status => {
      executeSend.mockResolvedValueOnce({
        status,
        issues: [{ message: 'internal', userSafeMessage: 'Respaldo pendiente' }],
      });
      const params = createParams();
      await deliverCensusEmail(params);
      expect(params.setStatus).toHaveBeenLastCalledWith('success');
      expect(params.warning).toHaveBeenCalledWith(
        'Envío completado con advertencias',
        'Respaldo pendiente'
      );
    }
  );
  it('shows only the safe validation message for test delivery', async () => {
    executeSend.mockResolvedValueOnce({
      status: 'failed',
      issues: [{ kind: 'validation', message: 'internal', userSafeMessage: 'Revisar correo' }],
    });
    const params = { ...createParams(), testModeEnabled: true, testRecipient: 'test@example.com' };
    await deliverCensusEmail(params);
    expect(params.setStatus).toHaveBeenLastCalledWith('error', 'Revisar correo');
    expect(params.warning).toHaveBeenCalledWith('Modo prueba', 'Revisar correo');
  });

  it('uses confirmWithPreSendReview when non-blocking advisories exist and skips it otherwise', async () => {
    executeSend.mockResolvedValue({ status: 'success', issues: [] });

    // No advisories -> regular confirm dialog
    const plainRecord = DataFactory.createMockDailyRecord('2026-07-04', {
      beds: {
        H1C1: DataFactory.createMockPatient('H1C1', {
          patientName: 'Paciente Normal',
          specialty: 'Medicina Interna',
        }),
      },
    });
    const confirmWithPreSendReview = vi.fn().mockResolvedValue(true);
    const plainParams = {
      ...createParams(),
      record: plainRecord,
      confirmWithPreSendReview,
      latestContext: { current: { record: plainRecord, currentDateString: '2026-07-04' } },
    };
    await deliverCensusEmail(plainParams);
    expect(confirmWithPreSendReview).not.toHaveBeenCalled();
    expect(plainParams.confirm).toHaveBeenCalledOnce();

    // Active CMA advisory -> interactive pre-send review modal
    const cmaRecord = DataFactory.createMockDailyRecord('2026-07-04', {
      beds: {
        CMA_H2C1: DataFactory.createMockPatient('CMA_H2C1', {
          patientName: 'Paciente CMA',
          specialty: 'Cirugía',
        }),
      },
    });
    const advisoryParams = {
      ...createParams(),
      record: cmaRecord,
      confirmWithPreSendReview,
      latestContext: { current: { record: cmaRecord, currentDateString: '2026-07-04' } },
    };
    await deliverCensusEmail(advisoryParams);
    expect(confirmWithPreSendReview).toHaveBeenCalledOnce();
    expect(advisoryParams.confirm).not.toHaveBeenCalled();
  });
});
