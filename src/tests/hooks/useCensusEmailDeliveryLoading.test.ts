// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCensusEmailDeliveryActions } from '@/features/census/email/hooks/useCensusEmailDeliveryActions';

const loadDelivery = vi.hoisted(() => vi.fn());
vi.mock('@/features/census/email/controllers/censusEmailDeliveryRuntime', () => {
  loadDelivery();
  throw new Error('delivery unavailable');
});

it('loads delivery only on request and reports a failed load without confirming or sending', async () => {
  const setStatus = vi.fn();
  const confirm = vi.fn();
  const error = vi.fn();
  const { result } = renderHook(() =>
    useCensusEmailDeliveryActions({
      record: null,
      currentDateString: '2026-07-04',
      nurseSignature: 'Enfermera sintética',
      selectedYear: 2026,
      selectedMonth: 6,
      selectedDay: 4,
      recipients: ['synthetic@example.com'],
      message: 'Censo sintético',
      status: 'idle',
      testModeEnabled: false,
      testRecipient: '',
      isAdminUser: true,
      setStatus,
      confirm,
      warning: vi.fn(),
      error,
    })
  );
  expect(loadDelivery).not.toHaveBeenCalled();
  await act(async () => result.current.sendEmail());
  expect(loadDelivery).toHaveBeenCalledOnce();
  expect(setStatus).toHaveBeenCalledWith(
    'error',
    expect.stringContaining('No se pudo cargar el envío de censo')
  );
  expect(setStatus).not.toHaveBeenCalledWith('success');
  expect(confirm).not.toHaveBeenCalled();
  expect(error).toHaveBeenCalledWith(
    'Error al enviar',
    expect.stringContaining('No se pudo cargar')
  );
});

it.each(['loading', 'success'] as const)(
  'skips email delivery when status is already %s',
  async blockedStatus => {
    loadDelivery.mockClear();
    const { result } = renderHook(() =>
      useCensusEmailDeliveryActions({
        record: null,
        currentDateString: '2026-07-04',
        nurseSignature: 'Enfermera sintética',
        selectedYear: 2026,
        selectedMonth: 6,
        selectedDay: 4,
        recipients: ['synthetic@example.com'],
        message: 'Censo sintético',
        status: blockedStatus,
        testModeEnabled: false,
        testRecipient: '',
        isAdminUser: true,
        setStatus: vi.fn(),
        confirm: vi.fn(),
        warning: vi.fn(),
        error: vi.fn(),
      })
    );
    await act(async () => result.current.sendEmail());
    expect(loadDelivery).not.toHaveBeenCalled();
  }
);
