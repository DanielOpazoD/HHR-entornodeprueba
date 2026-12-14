// @vitest-environment jsdom
import type { RayenExtensionHealthReport } from '@/features/rayen-import/bridge/extensionHealthBridge';
import { mocks, makeReport, expectConnection } from './support/extensionHealthHarness';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deriveHealthState,
  expireRayenExtensionHealthState,
  RAYEN_EXTENSION_HEALTH_LEASE_MS,
  absorbTransientHealthFailure,
  rayenExtensionHealthRecoveryDelayMs,
  useRayenExtensionHealth,
  type RayenExtensionHealthState,
} from '@/features/rayen-import/hooks/useRayenExtensionHealth';
import {
  RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
  type RayenExtensionHealthCheck,
} from '@/features/rayen-import/bridge/extensionHealthBridge';

describe('deriveHealthState', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requires both Rayen sources before allowing synchronization', () => {
    expectConnection(deriveHealthState(makeReport()), 'ready', true);
    expectConnection(
      deriveHealthState(
        makeReport({
          gestionCamas: { status: 'missing', message: 'Gestión de Camas no está abierta.' },
        })
      ),
      'blocked',
      false
    );
    expectConnection(
      deriveHealthState(
        makeReport({
          fichaMedico: { status: 'stale', message: 'Recarga Ficha Médico.' },
        })
      ),
      'blocked',
      false
    );
    const incompatible = deriveHealthState(makeReport({ protocolVersion: 1, version: '0.48.634' }));
    expectConnection(incompatible, 'incompatible', false);
    expect(incompatible.message).toContain('Recarga HHR');
    expectConnection(deriveHealthState(null, 'Sin extensión.'), 'offline', false);
  });

  it.each([
    ['0.48.9', false],
    ['0.48.60', false],
    ['0.6.0', false],
    ['0.48', false],
    ['0.48.61', true],
    ['0.48.61.0', true],
    ['0.48.62', true],
    ['0.48.63', true],
    ['0.48.64', true],
    ['0.48.65', true],
    ['0.48.66', true],
    ['0.48.67', true],
    ['0.48.68', true],
    ['0.48.69', true],
    ['0.48.70', true],
    ['0.48.71', true],
    ['0.48.72', true],
    ['0.48.100', true],
    ['0.49.0', true],
    ['1.0', true],
    ['unknown', false],
    ['', false],
  ])('compares extension %s numerically before allowing sync', (version, supported) => {
    const state = deriveHealthState(makeReport({ version }));
    expectConnection(state, supported ? 'ready' : 'incompatible', supported);
    if (!supported)
      expect(state.message).toContain(
        version === 'unknown' || !version ? 'Recarga HHR' : 'Actualiza'
      );
  });

  it('preserves incompatibility when its health lease expires', () => {
    const state = deriveHealthState(makeReport({ version: '0.48.60' }));
    expect(
      expireRayenExtensionHealthState(state, Date.now() + RAYEN_EXTENSION_HEALTH_LEASE_MS)
    ).toBe(state);
  });

  it('explica cuando Gestión de Camas funciona solo en segundo plano', () => {
    const state = deriveHealthState(
      makeReport({
        gestionCamas: {
          status: 'ready',
          message: 'API disponible.',
          pageState: 'login',
        },
      })
    );
    expectConnection(state, 'ready', true);
    expect(state.message).toContain('disponible en segundo plano');
  });

  it('bloquea el arranque cuando la sesión de Gestión de Camas está por vencer', () => {
    const expiring = deriveHealthState(
      makeReport({
        gestionCamas: {
          status: 'ready',
          message: 'Gestión de Camas conectada; la sesión vencerá pronto.',
          remainingSeconds: 120,
          expiring: true,
        },
      })
    );
    expectConnection(expiring, 'blocked', false);
    expect(expiring.blockedBy).toBe('gestionCamas');
    expect(expiring.message).toContain('vence en ~2 min');
    expect(expiring.message).toContain('Renuévala');
    expect(
      deriveHealthState(
        makeReport({
          gestionCamas: { status: 'missing', message: 'Gestión de Camas no está abierta.' },
        })
      ).blockedBy
    ).toBe('gestionCamas');
    expect(
      deriveHealthState(
        makeReport({ fichaMedico: { status: 'stale', message: 'Recarga Ficha Médico.' } })
      ).blockedBy
    ).toBe('fichaMedico');
  });

  it('bloquea el arranque cuando la sesión de Ficha Médico está por vencer (extensión ≥ 0.48.5)', () => {
    // Eloísa da sesiones de 24 h que vencen a hora fija (medido: 08:28), en
    // plena mañana de censo; antes la vigencia de Ficha Médico ni se publicaba.
    const expiring = deriveHealthState(
      makeReport({
        fichaMedico: {
          status: 'ready',
          message: 'Ficha Médico disponible. Sesión clínica vigente.',
          remainingSeconds: 150,
        },
      })
    );
    expectConnection(expiring, 'blocked', false);
    expect(expiring.blockedBy).toBe('fichaMedico');
    expect(expiring.message).toContain('Ficha Médico vence en ~3 min');
    expect(expiring.message).toContain('iniciar sesión en Eloísa');

    // Ya vencida: el mensaje no dice «vence en ~1 min».
    const expired = deriveHealthState(
      makeReport({
        fichaMedico: {
          status: 'ready',
          message: 'Ficha Médico disponible. Sesión clínica vigente.',
          remainingSeconds: 0,
        },
      })
    );
    expectConnection(expired, 'blocked', false);
    expect(expired.message).toContain('La sesión de Ficha Médico venció');

    expectConnection(
      deriveHealthState(
        makeReport({
          fichaMedico: {
            status: 'ready',
            message: 'Ficha Médico disponible. Sesión clínica vigente.',
            remainingSeconds: 23 * 3600,
          },
        })
      ),
      'ready',
      true
    );
  });

  it('permite sincronizar con vigencia holgada o sin expiración informada', () => {
    expectConnection(
      deriveHealthState(
        makeReport({
          gestionCamas: {
            status: 'ready',
            message: 'Gestión de Camas conectada con sesión vigente.',
            remainingSeconds: 1800,
          },
        })
      ),
      'ready',
      true
    );
    expectConnection(
      deriveHealthState(
        makeReport({
          gestionCamas: {
            status: 'ready',
            message: 'Gestión de Camas conectada.',
            remainingSeconds: null,
          },
        })
      ),
      'ready',
      true
    );
  });

  it('deja de confiar en un reporte que perdió más de dos latidos', () => {
    const now = Date.parse('2026-09-03T12:00:00.000Z');
    const fresh = deriveHealthState(
      makeReport({ checkedAt: new Date(now - RAYEN_EXTENSION_HEALTH_LEASE_MS + 1).toISOString() })
    );
    expect(expireRayenExtensionHealthState(fresh, now)).toBe(fresh);

    const expired = expireRayenExtensionHealthState(
      deriveHealthState(
        makeReport({ checkedAt: new Date(now - RAYEN_EXTENSION_HEALTH_LEASE_MS).toISOString() })
      ),
      now
    );
    expectConnection(expired, 'offline', false);
    expect(expired.message).toContain('dejó de actualizarse');
    expect(expired.report?.fichaMedico.status).toBe('stale');
    expect(expired.report?.gestionCamas.status).toBe('stale');
  });
});

describe('useRayenExtensionHealth', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps the latest active result when an earlier passive check answers late', async () => {
    let resolvePassive!: (value: RayenExtensionHealthCheck) => void;
    let resolveActive!: (value: RayenExtensionHealthCheck) => void;
    mocks.requestHealth
      .mockImplementationOnce(
        () => new Promise<RayenExtensionHealthCheck>(resolve => (resolvePassive = resolve))
      )
      .mockImplementationOnce(
        () => new Promise<RayenExtensionHealthCheck>(resolve => (resolveActive = resolve))
      );

    const { result } = renderHook(() => useRayenExtensionHealth());
    let activeRequest!: Promise<RayenExtensionHealthState>;
    act(() => {
      activeRequest = result.current.refresh({
        timeoutMs: RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
      });
    });

    expect(mocks.requestHealth).toHaveBeenNthCalledWith(1);
    expect(mocks.requestHealth).toHaveBeenNthCalledWith(2, RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS);

    await act(async () => {
      resolveActive({ report: makeReport() });
      await activeRequest;
    });
    expect(result.current.connection).toBe('ready');

    await act(async () => {
      resolvePassive({ report: null, error: 'Respuesta pasiva obsoleta.' });
      await Promise.resolve();
    });
    expect(result.current.connection).toBe('ready');
    expect(result.current.message).toContain('operativa');
  });

  it('adopta el estado empujado por la extensión y le da prioridad sobre chequeos en vuelo', async () => {
    let resolvePassive!: (value: RayenExtensionHealthCheck) => void;
    mocks.requestHealth.mockImplementationOnce(
      () => new Promise<RayenExtensionHealthCheck>(resolve => (resolvePassive = resolve))
    );

    const { result } = renderHook(() => useRayenExtensionHealth());
    expect(result.current.connection).toBe('checking');

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          source: window,
          data: {
            type: 'HHR_RAYEN_EXTENSION_HEALTH_PUSH',
            report: makeReport(),
            reason: 'heartbeat',
          },
        })
      );
      await Promise.resolve();
    });
    expect(result.current.connection).toBe('ready');
    expect(result.current.canSync).toBe(true);

    // El chequeo pasivo que quedó en vuelo NO pisa el push más fresco.
    await act(async () => {
      resolvePassive({ report: null, error: 'Respuesta pasiva obsoleta.' });
      await Promise.resolve();
    });
    expect(result.current.connection).toBe('ready');
  });

  it('adopts a directed repair report and invalidates an older health request', async () => {
    let resolvePassive!: (value: RayenExtensionHealthCheck) => void;
    mocks.requestHealth.mockImplementationOnce(
      () => new Promise<RayenExtensionHealthCheck>(resolve => (resolvePassive = resolve))
    );
    const repaired = makeReport();
    const { result } = renderHook(() => useRayenExtensionHealth());

    act(() => {
      result.current.adoptReport(repaired);
    });
    expect(result.current.connection).toBe('ready');
    expect(result.current.report).toEqual(repaired);

    await act(async () => {
      resolvePassive({ report: null, error: 'Respuesta global anterior.' });
      await Promise.resolve();
    });
    expect(result.current.connection).toBe('ready');
    expect(result.current.report).toEqual(repaired);
  });

  it('vence automáticamente la señal y consulta de nuevo al volver a primer plano o recuperar red', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-03T12:00:00.000Z'));
    try {
      mocks.requestHealth.mockResolvedValue({ report: makeReport() });
      const { result } = renderHook(() => useRayenExtensionHealth());
      await act(async () => Promise.resolve());
      expect(result.current.connection).toBe('ready');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(RAYEN_EXTENSION_HEALTH_LEASE_MS + 20);
      });
      expectConnection(result.current, 'offline', false);

      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(101);
      });
      expect(mocks.requestHealth).toHaveBeenCalledTimes(2);
      expect(result.current.connection).toBe('ready');
    } finally {
      vi.useRealTimers();
    }
  });

  it('no declara desconexión por un sondeo perdido mientras el último diagnóstico sigue vigente', () => {
    const healthy = deriveHealthState(makeReport());
    const missed = deriveHealthState(null, 'La extensión Eloísa no respondió a tiempo.');
    expectConnection(healthy, 'ready', true);
    expectConnection(missed, 'offline', false);

    // Dentro del arriendo se conserva el último verde en vez de parpadear a «desconectado».
    expect(absorbTransientHealthFailure(healthy, missed)).toBe(healthy);
  });

  it('does not retain a pending preflight forever when a concurrent passive refresh also times out', () => {
    const pending: RayenExtensionHealthState = {
      ...deriveHealthState(makeReport()),
      connection: 'checking',
      canSync: false,
    };
    const missed = deriveHealthState(null, 'La extensión no respondió.');
    expect(absorbTransientHealthFailure(pending, missed)).toBe(missed);
  });

  it('acepta la desconexión cuando el último diagnóstico bueno ya venció', () => {
    const checkedAt = new Date(Date.now() - RAYEN_EXTENSION_HEALTH_LEASE_MS - 1).toISOString();
    const stale = deriveHealthState(makeReport({ checkedAt }));
    const missed = deriveHealthState(null, 'La extensión Eloísa no respondió a tiempo.');

    expect(absorbTransientHealthFailure(stale, missed)).toBe(missed);
  });

  it('no enmascara un diagnóstico real de fuente bloqueada', () => {
    const healthy = deriveHealthState(makeReport());
    const blocked = deriveHealthState(
      makeReport({ gestionCamas: { status: 'stale', message: 'Sesión vencida.' } })
    );

    // Sólo se absorbe la ausencia de respuesta; un reporte que llega manda siempre.
    expect(absorbTransientHealthFailure(healthy, blocked)).toBe(blocked);
  });

  it.each(['relay_disconnected', 'session_unverified'] as const)(
    'conserva la conexión si un informe solo dice que no pudo comprobar (%s)',
    reason => {
      const healthy = deriveHealthState(makeReport());
      const missed = deriveHealthState(
        makeReport({ gestionCamas: { status: 'stale', reason, message: 'Sin respuesta.' } })
      );
      expectConnection(missed, 'blocked', false);
      expect(absorbTransientHealthFailure(healthy, missed)).toBe(healthy);
    }
  );

  it.each(['session_expired', 'tab_missing', 'outdated_tab'] as const)(
    'avisa de inmediato cuando la fuente realmente terminó (%s)',
    reason => {
      const healthy = deriveHealthState(makeReport());
      const ended = deriveHealthState(
        makeReport({ fichaMedico: { status: 'stale', reason, message: 'Terminó.' } })
      );
      expect(absorbTransientHealthFailure(healthy, ended)).toBe(ended);
    }
  );

  it('declara el corte si la comprobación sigue fallando al vencer el arriendo', () => {
    const checkedAt = new Date(Date.now() - RAYEN_EXTENSION_HEALTH_LEASE_MS - 1).toISOString();
    const lastGood = deriveHealthState(makeReport({ checkedAt }));
    const missed = deriveHealthState(
      makeReport({
        gestionCamas: { status: 'stale', reason: 'relay_disconnected', message: 'Sin respuesta.' },
      })
    );
    expect(absorbTransientHealthFailure(lastGood, missed)).toBe(missed);
  });

  it('un informe empujado por la extensión tampoco apaga la conexión por un sondeo perdido', async () => {
    mocks.requestHealth.mockResolvedValue({ report: makeReport() });
    const { result } = renderHook(() => useRayenExtensionHealth());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.connection).toBe('ready');
    const push = (gestionCamas: RayenExtensionHealthReport['gestionCamas']) =>
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            source: window,
            origin: window.location.origin,
            data: {
              type: 'HHR_RAYEN_EXTENSION_HEALTH_PUSH',
              report: makeReport({ gestionCamas }),
            },
          })
        );
      });

    push({ status: 'stale', reason: 'relay_disconnected', message: 'Sin respuesta.' });
    expectConnection(result.current, 'ready', true);

    push({ status: 'stale', reason: 'session_expired', message: 'Venció.' });
    expectConnection(result.current, 'blocked', false);
  });

  it('pausa sondeos ocultos y comprueba una vez al volver, aunque coincidan red y foco', async () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      mocks.requestHealth.mockResolvedValue({ report: null, error: 'Sin extensión' });
      const view = renderHook(() => useRayenExtensionHealth());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expectConnection(view.result.current, 'offline', false);
      window.dispatchEvent(new Event('focus'));
      hidden.mockReturnValue(true);
      await act(async () => {
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(3100);
      });
      expect(mocks.requestHealth).toHaveBeenCalledOnce();
      hidden.mockReturnValue(false);
      mocks.requestHealth.mockResolvedValue({ report: makeReport() });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(101);
      });
      expect(mocks.requestHealth).toHaveBeenCalledTimes(2);
      expectConnection(view.result.current, 'ready', true);
      view.unmount();
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it('espacia los reintentos automáticos sin pasarse del techo', () => {
    expect(rayenExtensionHealthRecoveryDelayMs(0)).toBe(3_000);
    expect(rayenExtensionHealthRecoveryDelayMs(1)).toBe(6_000);
    expect(rayenExtensionHealthRecoveryDelayMs(2)).toBe(12_000);
    expect(rayenExtensionHealthRecoveryDelayMs(50)).toBe(30_000);
  });

  it('se recupera sola cuando la conexión vuelve, sin intervención del usuario', async () => {
    vi.useFakeTimers();
    try {
      mocks.requestHealth.mockResolvedValue({
        report: null,
        error: 'La extensión Eloísa no está disponible.',
      } satisfies RayenExtensionHealthCheck);
      const view = renderHook(() => useRayenExtensionHealth());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expectConnection(view.result.current, 'offline', false);

      // La extensión vuelve: nadie enfoca la pestaña ni pulsa nada.
      mocks.requestHealth.mockResolvedValue({
        report: makeReport(),
      } satisfies RayenExtensionHealthCheck);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(rayenExtensionHealthRecoveryDelayMs(0) + 10);
      });

      expectConnection(view.result.current, 'ready', true);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
