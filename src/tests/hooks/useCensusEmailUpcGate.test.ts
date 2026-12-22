// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCensusEmailDeliveryActions } from '@/features/census/email/hooks/useCensusEmailDeliveryActions';
import { DataFactory } from '@/tests/factories/DataFactory';

const execute = vi.hoisted(() => vi.fn());
vi.mock(
  import('@/features/census/email/use-cases/sendCensusEmailUseCases'),
  async importOriginal => ({
    ...(await importOriginal()),
    executeSendCensusEmail: execute,
  })
);
const date = '2026-09-04';
const makeRecord = (completed: boolean) =>
  DataFactory.createMockDailyRecord(date, {
    beds: {
      R1: DataFactory.createMockPatient('R1', {
        patientName: 'Paciente sintético',
        upcChecklist: completed
          ? {
              uciCriteria: [],
              utiCriteria: [],
              classification: null,
              evaluatedAt: '2026-09-04T10:00:00Z',
              evaluatedForDate: date,
              evaluatedBedId: 'R1',
              evaluatedBy: { uid: 'test', displayName: 'Cuenta de prueba' },
              responsibleNurse: { name: 'Enfermera de prueba', source: 'assigned' },
            }
          : undefined,
      }),
    },
  });
const setup = (completed = true) => {
  const params: Parameters<typeof useCensusEmailDeliveryActions>[0] = {
    record: makeRecord(completed),
    currentDateString: date,
    nurseSignature: 'Enfermera',
    selectedYear: 2026,
    selectedMonth: 8,
    selectedDay: 4,
    recipients: ['test@example.com'],
    message: 'Prueba',
    status: 'idle',
    testModeEnabled: false,
    testRecipient: '',
    isAdminUser: true,
    setStatus: vi.fn(),
    confirm: vi.fn().mockResolvedValue(true),
    error: vi.fn(),
    warning: vi.fn(),
  };
  return { params, ...renderHook(useCensusEmailDeliveryActions, { initialProps: params }) };
};
beforeEach(() => {
  execute.mockReset().mockResolvedValue({
    status: 'success',
    data: { recipients: [], backupUploaded: true },
    issues: [],
  });
});

describe('UPC email confirmation gate', () => {
  it('never asks to confirm or sends when the current day is pending', async () => {
    const { result, params } = setup(false);
    await act(() => result.current.sendEmail());
    expect(params.confirm).not.toHaveBeenCalled();
    expect(params.warning).toHaveBeenCalledWith(
      'Evaluación UPC pendiente',
      expect.stringContaining('R1')
    );
    expect(params.setStatus).toHaveBeenCalledWith('error', expect.stringContaining('R1'));
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(['pending', 'different-day'])(
    'rechecks %s changes while confirmation is open',
    async change => {
      const { result, params, rerender } = setup();
      let confirm!: (accepted: boolean) => void;
      vi.mocked(params.confirm).mockReturnValue(
        new Promise(resolve => {
          confirm = resolve;
        })
      );
      let sending!: Promise<void>;
      act(() => {
        sending = result.current.sendEmail();
      });
      await waitFor(() => expect(params.confirm).toHaveBeenCalledTimes(1));
      rerender({
        ...params,
        record: change === 'pending' ? makeRecord(false) : params.record,
        currentDateString: change === 'different-day' ? '2026-09-05' : date,
      });
      await act(async () => {
        confirm(true);
        await sending;
      });
      expect(execute).not.toHaveBeenCalled();
      expect(params.setStatus).toHaveBeenCalledWith('error', expect.any(String));
      expect(params.warning).toHaveBeenCalledWith('Envío bloqueado', expect.any(String));
    }
  );
  it('ignores a double activation and allows a deliberate retry after cancelling', async () => {
    const { result, params } = setup();
    vi.mocked(params.confirm).mockResolvedValueOnce(false);
    await act(async () => {
      await Promise.all([result.current.sendEmail(), result.current.sendEmail()]);
    });
    expect(params.confirm).toHaveBeenCalledOnce();
    expect(execute).not.toHaveBeenCalled();
    await act(() => result.current.sendEmail());
    expect(execute).toHaveBeenCalledOnce();
  });

  it('allows a valid reviewed day through the existing confirmation and delivery', async () => {
    const { result, params } = setup();
    await act(() => result.current.sendEmail());
    expect(params.confirm).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ record: params.record }));
  });

  it('uses the latest selection at click time and sends only the recipients shown for confirmation', async () => {
    const { result, params, rerender } = setup();
    const send = result.current.sendEmail;
    const recipients = ['updated@example.com'];
    rerender({ ...params, recipients, message: 'Nuevo texto' });
    vi.mocked(params.confirm).mockImplementationOnce(async () => {
      rerender({ ...params, recipients: ['other@example.com'] });
      return true;
    });
    await act(() => send());
    expect(params.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining(recipients[0]) })
    );
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({ recipients, message: 'Nuevo texto' })
    );
  });
});
