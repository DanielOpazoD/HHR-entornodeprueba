// @vitest-environment jsdom
import * as cudyrOperationTelemetryModule from '@/features/cudyr/report/cudyrOperationTelemetry';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CudyrMonthlyRecoveryStrip,
  CudyrMonthlyRecoveryTrigger,
} from '@/features/cudyr/components/CudyrMonthlyRecovery';
import { useCudyrMonthlyRecovery } from '@/features/cudyr/hooks/useCudyrMonthlyRecovery';

const RecoveryHarness = ({
  month,
  onSaved,
  disabled = false,
}: {
  month: string;
  onSaved: () => void;
  disabled?: boolean;
}) => {
  const recovery = useCudyrMonthlyRecovery({ month, disabled, onSaved });
  return (
    <div>
      <CudyrMonthlyRecoveryTrigger recovery={recovery} disabled={disabled} />
      <CudyrMonthlyRecoveryStrip month={month} recovery={recovery} />
    </div>
  );
};
let recordCudyrOperation: ReturnType<typeof vi.spyOn>;
const recover = vi.hoisted(() => vi.fn());
const clock = vi.hoisted(() => ({ closed: true }));
vi.mock('@/features/cudyr/recovery/cudyrMonthlyRecovery', () => ({
  monthlyRecoveryWindow: () => (clock.closed ? { last: '2026-08-31', next: '2026-09-01' } : null),
  recoverCudyrMonthlyReports: recover,
}));
vi.mock('@/domain/cudyr/cudyrPending', () => ({
  resolveCudyrPendingStatus: () => ({ phase: clock.closed ? 'overdue' : 'application_window' }),
}));
beforeEach(() => {
  recover.mockReset();
  recordCudyrOperation = vi
    .spyOn(cudyrOperationTelemetryModule, 'recordCudyrOperation')
    .mockImplementation(() => undefined);
  clock.closed = true;
});
afterEach(() => {
  recordCudyrOperation.mockRestore();
});
describe('explicit monthly documentary action', () => {
  it('enables the action when the first night closes without navigation or source queries', () => {
    vi.useFakeTimers();
    clock.closed = false;
    const view = render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    try {
      expect(screen.getByText('Actualizar CUDYR')).toBeDisabled();
      clock.closed = true;
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByText('Actualizar CUDYR')).toBeEnabled();
      expect(recover).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });
  it('serializes stop/restart while an in-flight save is settling', async () => {
    let finish: (value: unknown) => void = () => {};
    recover.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    fireEvent.click(screen.getByText('Detener'));
    expect(screen.getByText('Deteniendo…')).toBeDisabled();
    expect(screen.getByText('Actualizando…')).toBeDisabled();
    fireEvent.click(screen.getByText('Actualizando…'));
    expect(recover).toHaveBeenCalledTimes(1);
    finish({ recovered: 1, reused: 0, failures: [] });
    await waitFor(() => expect(screen.getByText('Actualizar CUDYR')).toBeEnabled());
  });
  it('does not synchronize when opening and stays idle until requested', () => {
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    expect(recover).not.toHaveBeenCalled();
    expect(screen.queryByTestId('cudyr-monthly-recovery')).not.toBeInTheDocument();
  });
  it('shows reuse and pending states without declaring the month verified', async () => {
    const saved = vi.fn();
    recover.mockResolvedValue({
      recovered: 1,
      reused: 1,
      failures: [],
      verification: 'documentary',
    });
    render(<RecoveryHarness month="2026-08" onSaved={saved} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(recordCudyrOperation).toHaveBeenCalledExactlyOnceWith(
      'cudyr_monthly_recovery',
      expect.any(Number),
      'success',
      { recordCount: 1, unchangedCount: 1, failedCount: 0 }
    );
    expect(screen.getByText('Actualización de respaldos completada.')).toBeInTheDocument();
    expect(screen.queryByText(/quedaron verificados/)).not.toBeInTheDocument();
  });
  it('guides reconnection without claiming an interrupted month is complete', async () => {
    recover
      .mockResolvedValueOnce({
        extensionTimeout: true,
        failures: ['2026-08'],
        pendingDays: 1,
        remainingDays: [],
      })
      .mockResolvedValueOnce({
        recovered: 1,
        reused: 0,
        failures: [],
        pendingDays: 1,
        remainingDays: [],
      });
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Gestión de Camas.*F5/);
    expect(screen.queryByText(/quedaron verificados/)).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Reanudar' })[0]);
    expect(await screen.findByText(/quedaron verificados/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the source failure reason so a retry can address its cause', async () => {
    recover.mockImplementation(async (_month, _signal, progress) => {
      progress({
        reportMonth: '2026-10',
        status: 'failed',
        detail: 'Conecta Gestión de Camas para recuperar el mes.',
      });
      return { recovered: 0, reused: 0, failures: ['2026-10'] };
    });
    render(<RecoveryHarness month="2026-10" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    await waitFor(() => expect(screen.getByText(/Conecta Gestión de Camas/)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    expect(recordCudyrOperation).toHaveBeenCalledExactlyOnceWith(
      'cudyr_monthly_recovery',
      expect.any(Number),
      'partial',
      { recordCount: 0, unchangedCount: 0, failedCount: 1 }
    );
  });
  it('says which days still need a person once every source was consulted', async () => {
    recover.mockResolvedValue({
      recovered: 1,
      reused: 1,
      failures: [],
      pendingDays: 3,
      remainingDays: ['2026-08-12', '2026-08-24', '2026-08-31'],
      verification: 'documentary',
    });
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    const remaining = await screen.findByText(/Quedan 3 días sin verificar/);
    expect(remaining).toHaveTextContent('12-08-2026, 24-08-2026, 31-08-2026.');
    expect(remaining).toHaveTextContent('revise los casos pendientes en cada día');
    expect(remaining).not.toHaveTextContent('puede reintentar');
  });
  it.each([
    {
      when: 'only this device holds the day',
      days: ['2026-08-12'],
      failures: [],
      shown: 'sin sincronizar; sincronice y vuelva a actualizar',
      hidden: 'Eloísa ya fue consultada',
    },
    {
      when: 'another day needs review',
      days: ['2026-08-12', '2026-08-24'],
      failures: [],
      shown: 'guardados de este dispositivo: 12-08-2026. Eloísa ya fue consultada',
      hidden: 'sincronice y vuelva',
    },
    {
      when: 'the consultation also failed',
      days: ['2026-08-12'],
      failures: ['2026-08'],
      shown: 'guardados de este dispositivo: 12-08-2026. Algunas consultas no se completaron',
      hidden: 'sincronice y vuelva',
    },
  ])('asks to sync saves of this device when $when', async ({ days, failures, shown, hidden }) => {
    recover.mockResolvedValue({
      recovered: 0,
      reused: 0,
      failures,
      pendingDays: 0,
      remainingDays: days,
      localPendingDays: ['2026-08-12'],
      verification: 'documentary',
    });
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    const remaining = await screen.findByText(/sin verificar/);
    expect(remaining).toHaveTextContent(shown);
    expect(remaining).not.toHaveTextContent(hidden);
  });
  it('offers another attempt for remaining days when a consultation did not complete', async () => {
    recover.mockResolvedValue({
      recovered: 0,
      reused: 0,
      failures: ['2026-08-31'],
      pendingDays: 1,
      remainingDays: ['2026-08-31'],
      verification: 'documentary',
    });
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    expect(await screen.findByText(/Queda 1 día sin verificar/)).toHaveTextContent(
      'puede reintentar'
    );
  });
  it('confirms when the run leaves every closed day verified', async () => {
    recover.mockResolvedValue({
      recovered: 1,
      reused: 0,
      failures: [],
      pendingDays: 2,
      remainingDays: [],
      verification: 'documentary',
    });
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    expect(
      await screen.findByText('Todos los turnos cerrados quedaron verificados.')
    ).toBeInTheDocument();
    expect(screen.queryByText(/sin verificar/)).not.toBeInTheDocument();
  });
  it('asks for another attempt, not a review, when the final HHR read was partial', async () => {
    recover.mockResolvedValue({
      recovered: 1,
      reused: 0,
      failures: [],
      pendingDays: 1,
      // A stale or older result shape must not turn a partial read into a review request.
      remainingDays: ['2026-08-12'],
      verificationError:
        'La lectura final de HHR quedó incompleta; falta completar la conciliación. Puede reintentar.',
      verification: 'documentary',
    });
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    expect(await screen.findByText(/Puede reintentar/)).toBeInTheDocument();
    expect(screen.queryByText(/sin verificar/)).not.toBeInTheDocument();
    expect(screen.queryByText(/quedaron verificados/)).not.toBeInTheDocument();
    expect(screen.getByText('Actualizar CUDYR')).toBeEnabled();
    expect(recordCudyrOperation).toHaveBeenCalledExactlyOnceWith(
      'cudyr_monthly_recovery',
      expect.any(Number),
      'partial',
      { recordCount: 1, unchangedCount: 0, failedCount: 0 }
    );
  });
  it('does not claim every day verified when the final read was partial', async () => {
    recover.mockResolvedValue({
      recovered: 1,
      reused: 0,
      failures: [],
      pendingDays: 2,
      remainingDays: [],
      verificationError:
        'La lectura final de HHR quedó incompleta; falta completar la conciliación. Puede reintentar.',
      verification: 'documentary',
    });
    render(<RecoveryHarness month="2026-08" onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    expect(await screen.findByText(/Puede reintentar/)).toBeInTheDocument();
    expect(screen.queryByText(/quedaron verificados/)).not.toBeInTheDocument();
  });
  it('aborts on unmount and never refreshes another screen after an in-flight read', async () => {
    let finish: (value: unknown) => void = () => {};
    recover.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const saved = vi.fn();
    const view = render(<RecoveryHarness month="2026-08" onSaved={saved} />);
    fireEvent.click(screen.getByText('Actualizar CUDYR'));
    const signal = recover.mock.calls[0][1];
    view.unmount();
    expect(signal.aborted).toBe(true);
    finish({ recovered: 1, reused: 0, failures: [] });
    await Promise.resolve();
    expect(saved).not.toHaveBeenCalled();
    expect(recordCudyrOperation).not.toHaveBeenCalled();
  });
});
