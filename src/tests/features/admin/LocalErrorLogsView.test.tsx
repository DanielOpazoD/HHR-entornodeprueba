// @vitest-environment jsdom
vi.unmock('@/context/AuthContext');
const render = createAuthRender(createTestAuthValue({ role: 'viewer' }));
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalErrorLogsView } from '@/features/admin/components/LocalErrorLogsView';
import * as indexedDbErrorLogService from '@/services/storage/indexeddb/indexedDbErrorLogService';
import type { ErrorLog } from '@/services/utils/errorLogTypes';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';

let getErrorLogsSpy: ReturnType<typeof vi.spyOn>;
let clearErrorLogsSpy: ReturnType<typeof vi.spyOn>;

const buildLog = (overrides: Partial<ErrorLog> = {}): ErrorLog => ({
  id: 'err-1',
  timestamp: '2026-05-28T21:10:00.000Z',
  message: 'Fallo al guardar respaldo local',
  severity: 'high',
  stack: 'Error: fallo\n    at saveRecord',
  context: {
    module: 'Censo diario',
    action: 'Guardar paciente',
    bedLabel: 'Cama R1',
  },
  url: 'http://127.0.0.1:3021/census',
  userAgent: 'Vitest',
  ...overrides,
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const startRefreshAndClear = async () => {
  const user = userEvent.setup();
  const olderRead = deferred<ErrorLog[]>();
  const clear = deferred<void>();
  const newerRead = deferred<ErrorLog[]>();
  getErrorLogsSpy
    .mockResolvedValueOnce([buildLog()])
    .mockReturnValueOnce(olderRead.promise)
    .mockReturnValueOnce(newerRead.promise);
  clearErrorLogsSpy.mockReturnValueOnce(clear.promise);
  render(<LocalErrorLogsView />);
  await screen.findByText('Fallo al guardar respaldo local');
  await user.click(screen.getByRole('button', { name: 'Refrescar' }));
  await user.click(screen.getByRole('button', { name: 'Limpiar' }));
  await act(async () => clear.resolve(undefined));
  return { olderRead, newerRead };
};

describe('LocalErrorLogsView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getErrorLogsSpy = vi
      .spyOn(indexedDbErrorLogService, 'getErrorLogs')
      .mockResolvedValue([buildLog()]);
    clearErrorLogsSpy = vi
      .spyOn(indexedDbErrorLogService, 'clearErrorLogs')
      .mockResolvedValue(undefined);
    vi.spyOn(indexedDbErrorLogService, 'saveErrorLog').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('drops A rendered history and delayed reads when B enters', async () => {
    act(() => setSessionGeneration('synthetic-A'));
    const delayed = deferred<ErrorLog[]>();
    getErrorLogsSpy
      .mockResolvedValueOnce([buildLog()])
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce([]);
    render(<LocalErrorLogsView />);
    await screen.findByText('Fallo al guardar respaldo local');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Refrescar' }));
    act(() => setSessionGeneration('synthetic-B'));
    expect(screen.queryByText('Fallo al guardar respaldo local')).not.toBeInTheDocument();
    await screen.findByText('No hay errores locales registrados para tu usuario.');
    await act(async () => delayed.resolve([buildLog()]));
    expect(screen.queryByText('Fallo al guardar respaldo local')).not.toBeInTheDocument();
  });

  it('renders local technical error logs from IndexedDB', async () => {
    render(<LocalErrorLogsView />);

    expect(await screen.findByText('Errores locales')).toBeInTheDocument();
    expect(await screen.findByText('1 registro')).toBeInTheDocument();
    expect(screen.getByText('Fallo al guardar respaldo local')).toBeInTheDocument();
    expect(screen.getAllByText('Alta').length).toBeGreaterThan(0);
    expect(screen.getByText('/census')).toBeInTheDocument();
    expect(screen.getByText('module: Censo diario')).toBeInTheDocument();
    expect(screen.getByText('action: Guardar paciente')).toBeInTheDocument();
    expect(screen.getByText('bedLabel: Cama R1')).toBeInTheDocument();
  });

  it('shows captured episode and action after more than six technical keys', async () => {
    getErrorLogsSpy.mockResolvedValueOnce([
      buildLog({
        context: {
          ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`technical${i}`, i])),
          localSyncFailure: [
            {
              patientName: 'Paciente sintético A',
              clinicalEpisodeId: 'synthetic-A',
              bedLabel: 'R1',
              action: 'UPDATE_DAILY_RECORD',
            },
          ],
        },
      }),
    ]);
    render(<LocalErrorLogsView />);
    expect(await screen.findByText(/episodio: synthetic-A/)).toBeInTheDocument();
    expect(screen.getByText(/cama: R1/)).toBeInTheDocument();
    expect(screen.getByText(/action: UPDATE_DAILY_RECORD/)).toBeInTheDocument();
    expect(screen.queryByText(/Paciente sintético A/)).not.toBeInTheDocument();
  });

  it('shows a clear empty state when there are no local logs', async () => {
    getErrorLogsSpy.mockResolvedValueOnce([]);

    render(<LocalErrorLogsView />);

    expect(
      await screen.findByText('No hay errores locales registrados para tu usuario.')
    ).toBeInTheDocument();
  });

  it('refreshes and clears the local log store', async () => {
    const user = userEvent.setup();
    getErrorLogsSpy.mockResolvedValueOnce([buildLog()]).mockResolvedValueOnce([]);

    render(<LocalErrorLogsView />);

    expect(await screen.findByText('Fallo al guardar respaldo local')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Limpiar/i }));

    await waitFor(() => expect(clearErrorLogsSpy).toHaveBeenCalledTimes(1));
    expect(getErrorLogsSpy).toHaveBeenCalledTimes(2);
    expect(
      await screen.findByText('No hay errores locales registrados para tu usuario.')
    ).toBeInTheDocument();
  });

  it('does not pass a failed read off as an empty history', async () => {
    getErrorLogsSpy.mockRejectedValueOnce(new Error('Synthetic store failure'));

    render(<LocalErrorLogsView />);

    expect(
      await screen.findByText(
        'No se pudo leer el historial de errores de este navegador. Eso no significa que no haya errores.'
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText('No hay errores locales registrados para tu usuario.')
    ).not.toBeInTheDocument();
  });

  it('says so when the history could not be cleared, and keeps showing it', async () => {
    const user = userEvent.setup();
    clearErrorLogsSpy.mockRejectedValueOnce(new Error('Synthetic store failure'));

    render(<LocalErrorLogsView />);

    expect(await screen.findByText('Fallo al guardar respaldo local')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Limpiar/i }));

    expect(
      await screen.findByText('No se pudo limpiar el historial de errores de este navegador.')
    ).toBeInTheDocument();
    expect(screen.getByText('Fallo al guardar respaldo local')).toBeInTheDocument();
  });
  it('does not restore cleared records when an older refresh finishes last', async () => {
    const { olderRead, newerRead } = await startRefreshAndClear();
    await act(async () => newerRead.resolve([]));
    expect(
      screen.getByText('No hay errores locales registrados para tu usuario.')
    ).toBeInTheDocument();

    await act(async () => olderRead.resolve([buildLog()]));

    expect(screen.queryByText('Fallo al guardar respaldo local')).not.toBeInTheDocument();
    expect(screen.getByText('0 registros')).toBeInTheDocument();
    expect(
      screen.getByText('No hay errores locales registrados para tu usuario.')
    ).toBeInTheDocument();
  });

  it.each(['success', 'failure'])(
    'keeps loading the latest read after an older %s',
    async outcome => {
      const { olderRead, newerRead } = await startRefreshAndClear();
      await act(async () => {
        if (outcome === 'success') olderRead.resolve([buildLog()]);
        else olderRead.reject(new Error('Synthetic stale read failure'));
      });

      expect(screen.getByText('Cargando errores locales...')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Refrescar' })).toBeDisabled();
      expect(screen.queryByText(/No se pudo leer el historial/)).not.toBeInTheDocument();
      await act(async () => newerRead.resolve([]));
      expect(
        screen.getByText('No hay errores locales registrados para tu usuario.')
      ).toBeInTheDocument();
    }
  );

  it('does not display an obsolete read failure after the latest read succeeds', async () => {
    const { olderRead, newerRead } = await startRefreshAndClear();
    await act(async () => newerRead.resolve([]));
    await act(async () => olderRead.reject(new Error('Synthetic stale read failure')));

    expect(screen.queryByText(/No se pudo leer el historial/)).not.toBeInTheDocument();
    expect(
      screen.getByText('No hay errores locales registrados para tu usuario.')
    ).toBeInTheDocument();
  });

  it('keeps the latest read failure and known records after an older success', async () => {
    const { olderRead, newerRead } = await startRefreshAndClear();
    await act(async () => newerRead.reject(new Error('Synthetic latest read failure')));
    await act(async () => olderRead.resolve([buildLog({ message: 'Registro obsoleto' })]));

    expect(
      screen.getByText(
        'No se pudo leer el historial de errores de este navegador. Eso no significa que no haya errores.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Fallo al guardar respaldo local')).toBeInTheDocument();
    expect(screen.queryByText('Registro obsoleto')).not.toBeInTheDocument();
    expect(
      screen.queryByText('No hay errores locales registrados para tu usuario.')
    ).not.toBeInTheDocument();
  });
});
