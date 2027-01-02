// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as healthBridge from '@/features/rayen-import/bridge/extensionHealthBridge';
import { RAYEN_EXTENSION_PROTOCOL_VERSION } from '@/features/rayen-import/bridge/extensionHealthBridge';
import {
  mocks,
  resetRayenButton,
  createRayenImportState,
  renderRayenButton as render,
} from './rayenImportButtonTestFixtures';
import { RayenImportButton } from '@/features/rayen-import/components/RayenImportButton';

const { RAYEN_FILL_STALE_AFTER_MS } = await vi.importActual<
  typeof import('@/features/rayen-import/hooks/useRayenFillStatus')
>('@/features/rayen-import/hooks/useRayenFillStatus');

/**
 * Arranque del censo desde Eloísa.
 *
 * El día se acaba de crear vacío, así que su primera importación define la ocupación completa y
 * su diff es limpio por construcción (todos los pacientes son ingresos). Sin una exigencia propia
 * del intento, la política global `auto` lo aplicaría sin que nadie lo mire.
 *
 * La política llega por suscripción y parte en `loading`: el arranque tiene que esperarla. Cuando
 * se consumía antes, la compuerta de captura respondía «la política aún se está cargando», la
 * solicitud quedaba gastada y el día recién creado terminaba con historial 0 (E2E 09-09).
 */

describe('RayenImportButton · inicio del día desde Eloísa', () => {
  beforeEach(() => resetRayenButton());

  it('blocks an obsolete extension without exposing a download button in HHR and enables the minimum version', async () => {
    const actualHealth = await vi.importActual<
      typeof import('@/features/rayen-import/hooks/useRayenExtensionHealth')
    >('@/features/rayen-import/hooks/useRayenExtensionHealth');
    const report: healthBridge.RayenExtensionHealthReport = {
      version: '0.48.60',
      protocolVersion: RAYEN_EXTENSION_PROTOCOL_VERSION,
      syncPreflight: true,
      checkedAt: new Date().toISOString(),
      fichaMedico: { status: 'ready', message: 'Ficha sintética conectada.' },
      gestionCamas: { status: 'ready', message: 'Camas sintéticas conectadas.' },
    };
    const request = vi.spyOn(healthBridge, 'requestRayenExtensionHealth');
    request.mockResolvedValue({ report });
    mocks.useRayenExtensionHealth.mockImplementation(actualHealth.useRayenExtensionHealth);
    try {
      render(<RayenImportButton />);
      const button = screen.getByTestId('rayen-import-button');
      await waitFor(() =>
        expect(button).toHaveAttribute('title', expect.stringContaining('Actualiza'))
      );
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(mocks.triggerImport).not.toHaveBeenCalled();
      expect(
        screen.queryByRole('button', { name: /Descargar extensión|Actualización necesaria/ })
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/Descargar ZIP/)).not.toBeInTheDocument();

      const current = { ...report, version: '0.48.61', checkedAt: new Date().toISOString() };
      request.mockResolvedValue({ report: current });
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data: { type: healthBridge.RAYEN_EXTENSION_HEALTH_PUSH_TYPE, report: current },
          })
        );
      });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledOnce());
      expect(mocks.triggerImport).toHaveBeenCalledWith(
        expect.objectContaining({ connection: 'ready', canSync: true }),
        expect.anything(),
        undefined
      );
    } finally {
      request.mockRestore();
    }
  });

  it('exige revisión humana del intento aunque la política global sea automática', async () => {
    render(<RayenImportButton autoStartRequestId={7} onAutoStartHandled={vi.fn()} />);

    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    expect(mocks.triggerImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
    // Nunca se confirma sola: la revisión la abre el flujo, la cierra una persona.
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it.each(['isPreviewOpen', 'isStaffingProposalBusy'] as const)(
    'mantiene el inicio pendiente mientras %s y consulta una sola vez al liberarse',
    async flag => {
      mocks.useRayenImport.mockReturnValue(createRayenImportState({ [flag]: true }));
      const view = render(<RayenImportButton autoStartRequestId={21} />);
      expect(mocks.refreshHealth).not.toHaveBeenCalled();
      mocks.useRayenImport.mockReturnValue(createRayenImportState());
      view.rerender(<RayenImportButton autoStartRequestId={21} />);
      await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledOnce());
      expect(mocks.refreshHealth).toHaveBeenCalledOnce();
    }
  );

  it('consume la solicitud una sola vez y no repite la importación', async () => {
    const onAutoStartHandled = vi.fn();
    const { rerender } = render(
      <RayenImportButton autoStartRequestId={7} onAutoStartHandled={onAutoStartHandled} />
    );

    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    // It names the request it handled, so the census clears that one and no later one.
    expect(onAutoStartHandled).toHaveBeenCalledOnce();
    expect(onAutoStartHandled).toHaveBeenCalledWith(7);

    rerender(<RayenImportButton autoStartRequestId={7} onAutoStartHandled={onAutoStartHandled} />);
    expect(mocks.triggerImport).toHaveBeenCalledTimes(1);
  });

  it('espera a que la política global esté confirmada antes de consumir la solicitud', async () => {
    const onAutoStartHandled = vi.fn();
    mocks.useRayenImport.mockReturnValue(createRayenImportState({ policyStatus: 'loading' }));

    const { rerender } = render(
      <RayenImportButton autoStartRequestId={11} onAutoStartHandled={onAutoStartHandled} />
    );

    // Mientras carga no se gasta nada: ni preflight de la extensión ni la solicitud.
    expect(screen.getByTestId('rayen-import-button')).toBeDisabled();
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
    expect(mocks.triggerImport).not.toHaveBeenCalled();
    expect(onAutoStartHandled).not.toHaveBeenCalled();

    mocks.useRayenImport.mockReturnValue(createRayenImportState({ policyStatus: 'ready' }));
    rerender(<RayenImportButton autoStartRequestId={11} onAutoStartHandled={onAutoStartHandled} />);

    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    // La espera no relaja la exigencia de revisión humana del primer día.
    expect(mocks.triggerImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
    expect(onAutoStartHandled).toHaveBeenCalledTimes(1);

    // Y una vez atendida, la misma solicitud no vuelve a arrancar.
    rerender(<RayenImportButton autoStartRequestId={11} onAutoStartHandled={onAutoStartHandled} />);
    await waitFor(() => expect(mocks.refreshHealth).toHaveBeenCalledTimes(1));
    expect(mocks.triggerImport).toHaveBeenCalledTimes(1);
    expect(onAutoStartHandled).toHaveBeenCalledTimes(1);
  });

  it('no captura nada cuando la política global bloquea la sincronización', async () => {
    const onAutoStartHandled = vi.fn();
    mocks.useRayenImport.mockReturnValue(
      createRayenImportState({
        policyStatus: 'unauthorized',
        policyBlockReason:
          'Tu sesión perdió permisos para leer la política global. Vuelve a iniciar sesión para sincronizar.',
      })
    );

    render(<RayenImportButton autoStartRequestId={13} onAutoStartHandled={onAutoStartHandled} />);

    const syncButton = screen.getByTestId('rayen-import-button');
    expect(syncButton).toBeDisabled();
    expect(syncButton).toHaveAttribute('title', expect.stringContaining('Vuelve a iniciar sesión'));
    // Nada de captura dual condenada: la solicitud queda pendiente, no gastada.
    await waitFor(() => expect(mocks.refreshHealth).not.toHaveBeenCalled());
    expect(mocks.triggerImport).not.toHaveBeenCalled();
    expect(onAutoStartHandled).not.toHaveBeenCalled();
  });

  it('conserva la solicitud cuando la captura la bloquea sin dejar evidencia y la reintenta', async () => {
    const onAutoStartHandled = vi.fn();
    const blockedTrigger = vi.fn().mockResolvedValue('blocked');
    mocks.useRayenImport.mockReturnValue(createRayenImportState({ triggerImport: blockedTrigger }));

    const { rerender } = render(
      <RayenImportButton autoStartRequestId={17} onAutoStartHandled={onAutoStartHandled} />
    );

    await waitFor(() => expect(blockedTrigger).toHaveBeenCalledTimes(1));
    // Sin run no hay historial: la solicitud no se da por atendida.
    await waitFor(() => expect(onAutoStartHandled).not.toHaveBeenCalled());

    // Cuando la compuerta cambia (por ejemplo, el censo terminó de cargar), el mismo id arranca.
    const startedTrigger = vi.fn().mockResolvedValue('started');
    mocks.useRayenImport.mockReturnValue(createRayenImportState({ triggerImport: startedTrigger }));
    rerender(<RayenImportButton autoStartRequestId={17} onAutoStartHandled={onAutoStartHandled} />);

    await waitFor(() => expect(startedTrigger).toHaveBeenCalledTimes(1));
    expect(startedTrigger).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
    await waitFor(() => expect(onAutoStartHandled).toHaveBeenCalledTimes(1));
  });

  it('waits for both sources to reconnect before retrying a pending start without a busy loop', async () => {
    const ready = mocks.useRayenExtensionHealth();
    const onAutoStartHandled = vi.fn();
    mocks.triggerImport.mockResolvedValue('started');
    mocks.useRayenExtensionHealth.mockReturnValue({
      ...ready,
      connection: 'blocked',
      canSync: false,
    });
    const view = render(
      <RayenImportButton autoStartRequestId={18} onAutoStartHandled={onAutoStartHandled} />
    );
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
    expect(onAutoStartHandled).not.toHaveBeenCalled();
    view.rerender(
      <RayenImportButton autoStartRequestId={18} onAutoStartHandled={onAutoStartHandled} />
    );
    expect(mocks.refreshHealth).not.toHaveBeenCalled();

    mocks.useRayenExtensionHealth.mockReturnValue(ready);
    view.rerender(
      <RayenImportButton autoStartRequestId={18} onAutoStartHandled={onAutoStartHandled} />
    );
    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    expect(onAutoStartHandled).toHaveBeenCalledTimes(1);
  });

  it('waits for an earlier nursing proposal to finish applying, then starts the request', async () => {
    const fillStore = await vi.importActual<
      typeof import('@/features/rayen-import/hooks/useRayenFillStatus')
    >('@/features/rayen-import/hooks/useRayenFillStatus');
    mocks.useRayenFillProgress.mockImplementation(fillStore.useRayenFillProgress);
    // An earlier synchronization's nursing proposal is being saved; the capture gate refuses it.
    fillStore.reportRayenStaffingOutcome('applying');
    const outcomes: string[] = [];
    const triggerImport = vi.fn(async () => {
      const outcome = fillStore.resetRayenFillProgress() ? 'started' : 'blocked';
      outcomes.push(outcome);
      return outcome;
    });
    mocks.useRayenImport.mockReturnValue(createRayenImportState({ triggerImport }));
    const onAutoStartHandled = vi.fn();
    render(<RayenImportButton autoStartRequestId={22} onAutoStartHandled={onAutoStartHandled} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(triggerImport).not.toHaveBeenCalled();

    act(() => {
      fillStore.reportRayenStaffingOutcome('resolved');
    });

    await waitFor(() => expect(onAutoStartHandled).toHaveBeenCalledTimes(1));
    expect(outcomes).toEqual(['started']);
    expect(triggerImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
  });

  describe('a hung earlier clinical reading', () => {
    const renderWithHungFill = async (startedAgoMs: number) => {
      const fillStore = await vi.importActual<
        typeof import('@/features/rayen-import/hooks/useRayenFillStatus')
      >('@/features/rayen-import/hooks/useRayenFillStatus');
      mocks.useRayenFillProgress.mockImplementation(fillStore.useRayenFillProgress);
      fillStore.resetRayenFillProgress();
      expect(fillStore.beginRayenFill(4, Date.now() - startedAgoMs)).toBe(true);
      const hungAttempt = fillStore.getRayenFillAttemptId();
      const abortHungWorker = vi.fn();
      fillStore.registerRayenFillAbort(abortHungWorker, hungAttempt);
      // The real capture gate: the watchdog inside it releases a reading past its deadline.
      const outcomes: string[] = [];
      const triggerImport = vi.fn(async () => {
        const outcome = fillStore.resetRayenFillProgress() ? 'started' : 'blocked';
        outcomes.push(outcome);
        return outcome;
      });
      mocks.useRayenImport.mockReturnValue(createRayenImportState({ triggerImport }));
      const onAutoStartHandled = vi.fn();
      render(<RayenImportButton autoStartRequestId={23} onAutoStartHandled={onAutoStartHandled} />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      return {
        fillStore,
        hungAttempt,
        abortHungWorker,
        outcomes,
        triggerImport,
        onAutoStartHandled,
      };
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('waits for the watchdog deadline, then releases the reading and starts once', async () => {
      const run = await renderWithHungFill(0);
      expect(run.triggerImport).not.toHaveBeenCalled();
      expect(screen.getByTestId('rayen-import-button')).toBeDisabled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(RAYEN_FILL_STALE_AFTER_MS - 1_000);
      });
      expect(run.triggerImport).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(run.outcomes).toEqual(['started']);
      expect(run.triggerImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
        reviewRequirement: 'day_bootstrap',
      });
      expect(run.onAutoStartHandled).toHaveBeenCalledTimes(1);
      // One worker: the hung one is stopped and its late completion no longer owns the store.
      expect(run.abortHungWorker).toHaveBeenCalledTimes(1);
      run.fillStore.endRayenFill(0, false, run.hungAttempt);
      expect(run.fillStore.getRayenFillProgressSnapshot()).toMatchObject({
        running: false,
        outcome: 'idle',
      });
    });

    it('attempts at once when the reading was already past its deadline on mount', async () => {
      const run = await renderWithHungFill(RAYEN_FILL_STALE_AFTER_MS + 60_000);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(run.outcomes).toEqual(['started']);
      expect(run.onAutoStartHandled).toHaveBeenCalledTimes(1);
      expect(run.abortHungWorker).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('rayen-import-button')).toBeEnabled();
    });
  });

  it('does not preflight an incompatible version during automatic startup', async () => {
    const { deriveHealthState } = await vi.importActual<
      typeof import('@/features/rayen-import/hooks/useRayenExtensionHealth')
    >('@/features/rayen-import/hooks/useRayenExtensionHealth');
    const ready = mocks.useRayenExtensionHealth();
    mocks.useRayenExtensionHealth.mockReturnValue({
      ...ready,
      ...deriveHealthState({ ...ready.report, version: '0.48.60' }),
    });
    const view = render(<RayenImportButton autoStartRequestId={20} onAutoStartHandled={vi.fn()} />);
    view.rerender(<RayenImportButton autoStartRequestId={20} onAutoStartHandled={vi.fn()} />);
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
  });

  it('espera al censo del día antes de arrancar y no repite cuando llega', async () => {
    const onAutoStartHandled = vi.fn();
    mocks.useDailyRecordRecord.mockReturnValue(null);

    const { rerender } = render(
      <RayenImportButton
        selectedDate="2026-09-10"
        autoStartRequestId={19}
        onAutoStartHandled={onAutoStartHandled}
      />
    );

    await waitFor(() => expect(mocks.refreshHealth).not.toHaveBeenCalled());
    expect(mocks.triggerImport).not.toHaveBeenCalled();
    expect(onAutoStartHandled).not.toHaveBeenCalled();

    mocks.useDailyRecordRecord.mockReturnValue({ date: '2026-09-10' });
    rerender(
      <RayenImportButton
        selectedDate="2026-09-10"
        autoStartRequestId={19}
        onAutoStartHandled={onAutoStartHandled}
      />
    );

    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onAutoStartHandled).toHaveBeenCalledTimes(1));
  });

  it('no exige revisión adicional cuando la sincronización la inicia una persona', async () => {
    render(<RayenImportButton />);

    expect(mocks.triggerImport).not.toHaveBeenCalled();
    screen.getByTestId('rayen-import-button').click();

    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    // La política global gobierna sola: el intento manual no la endurece.
    expect(mocks.triggerImport).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      undefined
    );
  });
});

const policyImportState = (policyStatus: 'ready' | 'loading' | 'unauthorized') =>
  createRayenImportState({ policyStatus });

describe('RayenImportButton policy readiness', () => {
  beforeEach(() => resetRayenButton());

  it('blocks synchronization when policy access is unauthorized', () => {
    mocks.useRayenImport.mockReturnValue({
      ...policyImportState('unauthorized'),
      policyBlockReason:
        'Tu sesión perdió permisos para leer la política global. Vuelve a iniciar sesión para sincronizar.',
    });

    render(<RayenImportButton />);

    const syncButton = screen.getByTestId('rayen-import-button');
    expect(syncButton).toBeDisabled();
    expect(syncButton).toHaveAttribute('title', expect.stringContaining('Vuelve a iniciar sesión'));
    fireEvent.click(syncButton);
    expect(mocks.triggerImport).not.toHaveBeenCalled();
  });

  it('waits for the global policy instead of spending capture while it loads', async () => {
    const preloadEngine = vi.fn();
    mocks.useRayenImport.mockReturnValue({ ...policyImportState('loading'), preloadEngine });
    const { rerender } = render(<RayenImportButton />);

    const loadingButton = screen.getByTestId('rayen-import-button');
    expect(loadingButton).toBeDisabled();
    expect(screen.queryByText('Listo para sincronizar')).not.toBeInTheDocument();
    expect(loadingButton).toHaveAttribute('title', expect.stringContaining('aún se está cargando'));
    fireEvent.pointerEnter(loadingButton);
    fireEvent.focus(loadingButton);
    expect(preloadEngine).not.toHaveBeenCalled();
    fireEvent.click(loadingButton);
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
    expect(mocks.triggerImport).not.toHaveBeenCalled();

    mocks.useRayenImport.mockReturnValue({ ...policyImportState('ready'), preloadEngine });
    rerender(<RayenImportButton />);

    const readyButton = screen.getByTestId('rayen-import-button');
    expect(readyButton).toBeEnabled();
    expect(screen.getByText('Listo para sincronizar')).toBeVisible();
    fireEvent.pointerEnter(readyButton);
    fireEvent.focus(readyButton);
    expect(preloadEngine).toHaveBeenCalledTimes(2);
    expect(mocks.refreshHealth).not.toHaveBeenCalled();
    expect(mocks.triggerImport).not.toHaveBeenCalled();
    fireEvent.click(readyButton);
    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
  });
});
