// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmptyDayPrompt } from '@/features/census/components/EmptyDayPrompt';
import {
  clearOperationalTelemetryEvents,
  getOperationalTelemetryEvents,
} from '@/services/observability/operationalTelemetryRecorder';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

vi.mock('@/features/census/components/moa/MoaCompanion', () => ({
  CensusEmptyMoa: () => <span data-testid="census-empty-moa" />,
}));

vi.mock('@/features/rayen-import/public', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/rayen-import/public')>()),
  RayenDayBootstrapButton: ({
    disabled,
    onReady,
    copySourceDate,
    onCopyPrevious,
  }: {
    disabled?: boolean;
    onReady: () => void;
    copySourceDate: string;
    onCopyPrevious: () => Promise<boolean>;
  }) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => void onCopyPrevious().then(copied => copied && onReady())}
    >
      {`Copiar pacientes del ${Number(copySourceDate.slice(-2))}`}
    </button>
  ),
}));

const renderPrompt = (
  date: string,
  options: {
    source?: 'remote_missing' | 'sync_pending' | 'local_cache_empty' | 'date_mismatch';
    onCreateDay?: (...args: unknown[]) => Promise<boolean>;
    onReady?: () => void;
    readOnly?: boolean;
    previousRecordDate?: string;
    onRetry?: () => void;
  } = {}
) =>
  render(
    <EmptyDayPrompt
      selectedDay={Number(date.slice(-2))}
      selectedMonth={Number(date.slice(5, 7)) - 1}
      currentDateString={date}
      copySource={
        options.onRetry
          ? { status: 'unavailable', retry: options.onRetry }
          : { status: 'available', date: options.previousRecordDate ?? '2026-09-22' }
      }
      onCreateDay={options.onCreateDay ?? vi.fn().mockResolvedValue(true)}
      onRayenBootstrapReady={options.onReady ?? vi.fn()}
      readOnly={options.readOnly}
      emptyStateDiagnostic={
        options.source
          ? {
              source: options.source,
              message: 'Diagnóstico técnico que no corresponde mostrar a enfermería.',
            }
          : undefined
      }
    />
  );

describe('EmptyDayPrompt · una acción para iniciar desde Eloísa', () => {
  beforeEach(() => {
    setSessionGeneration('test-empty-day-prompt', 'user:test');
    clearOperationalTelemetryEvents();
  });

  afterEach(() => {
    clearOperationalTelemetryEvents();
    setSessionGeneration(null);
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('keeps only a disabled copy action when the adjacent prior census is unavailable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T17:00:00Z'));
    const onCreateDay = vi.fn().mockResolvedValue(true);
    const onReady = vi.fn();
    renderPrompt('2026-09-24', { source: 'remote_missing', onCreateDay, onReady });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText(/Firebase|copia local/i)).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole('button'));
      await Promise.resolve();
    });
    expect(screen.getByRole('button')).toBeDisabled();
    expect(onCreateDay).not.toHaveBeenCalled();
    expect(onReady).not.toHaveBeenCalled();
  });

  it('retries only the source read when yesterday could not be checked', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T17:00:00Z'));
    const onRetry = vi.fn();
    const onCreateDay = vi.fn();
    renderPrompt('2026-09-24', { source: 'remote_missing', onRetry, onCreateDay });
    expect(screen.getByRole('button', { name: 'Copiar pacientes del 23' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Reintentar/ }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onCreateDay).not.toHaveBeenCalled();
  });

  it('copies the adjacent census before starting the Eloísa import', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T17:00:00Z'));
    const onCreateDay = vi.fn().mockResolvedValue(true);
    const onReady = vi.fn();
    renderPrompt('2026-09-24', {
      source: 'remote_missing',
      previousRecordDate: '2026-09-23',
      onCreateDay,
      onReady,
    });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copiar pacientes del 23' }));
    });
    expect(onCreateDay).toHaveBeenCalledWith('2026-09-23');
    expect(onReady).toHaveBeenCalledOnce();
  });

  it('keeps the copy action visible but disabled before the 08:00 unlock', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T10:00:00Z'));
    const onCreateDay = vi.fn().mockResolvedValue(true);
    renderPrompt('2026-09-24', {
      source: 'remote_missing',
      previousRecordDate: '2026-09-23',
      onCreateDay,
    });
    const button = screen.getByRole('button', { name: 'Copiar pacientes del 23' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onCreateDay).not.toHaveBeenCalled();
    // 08:00 on a mainland device is still 06:00 at the hospital.
    act(() => {
      vi.setSystemTime(new Date('2026-09-24T11:00:00Z'));
      vi.advanceTimersByTime(60_000);
    });
    expect(button).toBeDisabled();
    act(() => {
      vi.setSystemTime(new Date('2026-09-24T13:00:00Z'));
      vi.advanceTimersByTime(60_000);
    });
    expect(button).toBeEnabled();
  });

  it('copies only the adjacent prior date for a confirmed empty historical day', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T17:00:00Z'));
    const onCreateDay = vi.fn().mockResolvedValue(true);
    renderPrompt('2026-09-20', {
      onCreateDay,
      source: 'date_mismatch',
      previousRecordDate: '2026-09-19',
    });
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copiar pacientes del 19' }));
    });
    expect(onCreateDay).toHaveBeenCalledWith('2026-09-19');
  });

  it('keeps the copy-only label when an open tab ages', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T17:00:00Z'));
    renderPrompt('2026-09-24', { source: 'remote_missing' });
    expect(screen.getByRole('button', { name: 'Copiar pacientes del 23' })).toBeDisabled();
    vi.setSystemTime(new Date('2026-10-04T17:00:00Z'));
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByRole('button', { name: 'Copiar pacientes del 23' })).toBeDisabled();
  });

  it('does not create an empty day while the remote check is pending or unavailable', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T17:00:00Z'));
    const pending = renderPrompt('2026-09-24', { source: 'sync_pending' });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(/Comprobando si ya existe/i)).toBeInTheDocument();
    pending.unmount();
    renderPrompt('2026-09-24', { source: 'local_cache_empty' });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(/Revisa tu conexión/i)).toBeInTheDocument();
  });

  it('offers an older historical bootstrap while rejecting future dates and guest actions', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-24T17:00:00Z'));
    const old = renderPrompt('2026-09-15', { source: 'date_mismatch' });
    expect(screen.getByRole('button', { name: 'Copiar pacientes del 14' })).toBeDisabled();
    old.unmount();
    const future = renderPrompt('2026-09-25', {
      source: 'date_mismatch',
      previousRecordDate: '2026-09-24',
    });
    expect(screen.getByRole('button')).toBeDisabled();
    future.unmount();
    renderPrompt('2026-09-24', { source: 'remote_missing', readOnly: true });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('retains the diagnostic source in telemetry without showing technical detail', () => {
    renderPrompt('2026-09-24', { source: 'remote_missing' });
    expect(screen.queryByText(/Diagnóstico técnico/i)).not.toBeInTheDocument();
    expect(getOperationalTelemetryEvents()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operation: 'census_empty_state_visible',
          status: 'degraded',
          context: expect.objectContaining({ source: 'remote_missing' }),
        }),
      ])
    );
  });
});
