import { afterEach, describe, expect, it, vi } from 'vitest';

import '~/eloisa-extension/clinico/clinical-day-runtime.js';
import '~/eloisa-extension/censo/census-sync-horizon-runtime.js';
import '~/eloisa-extension/contratos/clinical-read-error-contract.js';
import '~/eloisa-extension/censo/capture-read-recovery.js';
import '~/eloisa-extension/censo/rayen-sync-bundle-runtime.js';

interface SyncBundleCaptureResult {
  ok?: boolean;
  error?: string;
  snapshot?: Record<string, unknown>;
  bundle?: Record<string, unknown> & { captureTimingsMs?: Record<string, number> };
}

interface SyncBundleRuntime {
  MAX_SOURCE_SKEW_MS: number;
  capture: (input: Record<string, unknown>) => Promise<SyncBundleCaptureResult>;
}

const runtime = (globalThis as typeof globalThis & { HhrRayenSyncBundleRuntime: SyncBundleRuntime })
  .HhrRayenSyncBundleRuntime;

const readyHealth = {
  fichaMedico: { status: 'ready', message: 'Ficha Médico disponible.' },
  gestionCamas: { status: 'ready', message: 'Gestión de Camas disponible.' },
};

const snapshot = {
  capturedAt: '2026-07-24T10:00:00.000Z',
  facilityId: 1342,
  encounters: [],
  isComplete: true,
};

const report = {
  ok: true,
  rows: [],
  facilityId: 1342,
  capturedAt: '2026-07-24T10:00:20.000Z',
};

const capture = (overrides: Record<string, unknown> = {}) => {
  const times = [new Date('2026-07-24T18:00:00.000Z'), new Date('2026-07-24T18:00:21.000Z')];
  return runtime.capture({
    dateStart: '2026-07-24',
    dateEnd: '2026-07-25',
    readHealth: vi.fn().mockResolvedValue(readyHealth),
    readFichaScope: vi.fn().mockResolvedValue('1342:3:5'),
    readSnapshot: vi.fn().mockResolvedValue({ snapshot }),
    readReport: vi.fn().mockResolvedValue(report),
    now: () => times.shift() ?? new Date('2026-07-24T10:00:21.000Z'),
    idFactory: () => 'sync-bundle-1',
    ...overrides,
  });
};

describe('Rayen synchronized source bundle', () => {
  afterEach(() => vi.useRealTimers());

  it('measures source durations independently without serializing the concurrent reads', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const delay = <T>(ms: number, result: T) =>
      new Promise<T>(resolve => setTimeout(() => resolve(result), ms));
    const starts: number[] = [];
    let healthCalls = 0;
    const pending = capture({
      readHealth: () => delay(healthCalls++ === 0 ? 30 : 20, readyHealth),
      readSnapshot: () => {
        starts.push(performance.now());
        return delay(120, { snapshot });
      },
      readReport: () => {
        starts.push(performance.now());
        return delay(450, report);
      },
    });
    await vi.advanceTimersByTimeAsync(500);
    expect(starts).toEqual([30, 30]);
    await expect(pending).resolves.toMatchObject({
      ok: true,
      bundle: {
        captureTimingsMs: {
          captureHealthBefore: 30,
          captureFichaMedico: 120,
          captureGestionCamas: 450,
          captureHealthAfter: 20,
        },
      },
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('recovers one fast Ficha network failure without rereading successful discharge evidence', async () => {
    const readSnapshot = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce({ snapshot });
    const readReport = vi.fn().mockResolvedValue(report);
    const readHealth = vi.fn().mockResolvedValue(readyHealth);
    const result = await capture({ readSnapshot, readReport, readHealth });
    expect(result).toMatchObject({ ok: true, bundle: { captureRetries: 1 } });
    expect(readSnapshot).toHaveBeenCalledTimes(2);
    expect(readReport).toHaveBeenCalledTimes(1);
    expect(readHealth).toHaveBeenNthCalledWith(2, { force: true });
    expect(readHealth).toHaveBeenNthCalledWith(3, { force: true });
  });

  it('retries only the failed report with the original historical interval, at most once', async () => {
    const readSnapshot = vi.fn().mockResolvedValue({ snapshot });
    const readReport = vi
      .fn()
      .mockResolvedValue({ error: 'Falló la descarga del reporte: Failed to fetch' });
    const result = await capture({ dateStart: '2026-07-17', readSnapshot, readReport });
    expect(result).toMatchObject({
      error: expect.stringContaining('Failed to fetch'),
      captureRetries: 1,
    });
    expect(readSnapshot).toHaveBeenCalledTimes(1);
    expect(readReport.mock.calls).toEqual([
      [{ dateStart: '2026-07-17', dateEnd: '2026-07-25' }],
      [{ dateStart: '2026-07-17', dateEnd: '2026-07-25' }],
    ]);
  });

  it.each([
    'HTTP 403 Failed to fetch',
    'La sesión venció: Failed to fetch',
    'AbortError',
    'Tiempo de espera agotado',
    'Censo inválido',
  ])('does not retry permanent or exhausted failures: %s', async error => {
    const readSnapshot = vi.fn().mockResolvedValue({ error });
    expect(await capture({ readSnapshot })).toHaveProperty('error', error);
    expect(readSnapshot).toHaveBeenCalledTimes(1);
  });

  it('does not retry a fast failure when another source has a permanent failure', async () => {
    const readSnapshot = vi.fn().mockResolvedValue({ error: 'Failed to fetch' });
    const readReport = vi.fn().mockResolvedValue({ error: 'HTTP 403' });
    await capture({ readSnapshot, readReport });
    expect(readSnapshot).toHaveBeenCalledTimes(1);
    expect(readReport).toHaveBeenCalledTimes(1);
  });

  it('does not start recovery after the fast-failure budget or when health has expired', async () => {
    let clock = 0;
    const readSnapshot = vi.fn().mockImplementation(async () => {
      clock = 20_001;
      return { error: 'Failed to fetch' };
    });
    await capture({ readSnapshot, monotonicNow: () => clock });
    expect(readSnapshot).toHaveBeenCalledTimes(1);
    readSnapshot.mockReset().mockResolvedValue({ error: 'Failed to fetch' });
    const readHealth = vi
      .fn()
      .mockResolvedValueOnce(readyHealth)
      .mockResolvedValueOnce({
        ...readyHealth,
        fichaMedico: { status: 'stale', message: 'Sesión vencida' },
      });
    await capture({ readSnapshot, readHealth });
    expect(readSnapshot).toHaveBeenCalledTimes(1);
  });

  it('cancellation during the health recheck prevents a retry and drops the capture', async () => {
    let cancelled = false;
    const readSnapshot = vi.fn().mockResolvedValue({ error: 'Failed to fetch' });
    const readHealth = vi
      .fn()
      .mockResolvedValueOnce(readyHealth)
      .mockImplementationOnce(async () => {
        cancelled = true;
        return readyHealth;
      });
    expect(
      await capture({ readSnapshot, readHealth, isCancelled: () => cancelled })
    ).toHaveProperty('cancelled', true);
    expect(readSnapshot).toHaveBeenCalledTimes(1);
  });

  it.each(
    ['initial', 'recovery', 'final'].flatMap(stage =>
      ['ready', 'unhealthy', 'rejected'].map(settlement => ({ stage, settlement }))
    )
  )(
    'cancellation wins at $stage health with a $settlement result',
    async ({ stage, settlement }) => {
      let cancelled = false;
      let calls = 0;
      const readHealth = vi.fn(async () => {
        if (++calls === (stage === 'initial' ? 1 : 2)) {
          cancelled = true;
          if (settlement === 'rejected') throw new Error('Failed to fetch');
          if (settlement === 'unhealthy')
            return { ...readyHealth, fichaMedico: { status: 'stale', message: 'Sesión vencida' } };
        }
        return readyHealth;
      });
      const readSnapshot = vi
        .fn()
        .mockResolvedValue(stage === 'recovery' ? { error: 'Failed to fetch' } : { snapshot });
      expect(
        await capture({ readHealth, readSnapshot, isCancelled: () => cancelled })
      ).toHaveProperty('cancelled', true);
      expect(readSnapshot).toHaveBeenCalledTimes(stage === 'initial' ? 0 : 1);
    }
  );

  it('drops a recovered read when the caller cancels during the retry', async () => {
    let cancelled = false;
    const readSnapshot = vi
      .fn()
      .mockResolvedValueOnce({ error: 'Failed to fetch' })
      .mockImplementationOnce(async () => {
        cancelled = true;
        return { snapshot };
      });
    expect(await capture({ readSnapshot, isCancelled: () => cancelled })).toHaveProperty(
      'cancelled',
      true
    );
  });

  it('retains the same-facility and source-skew guards after recovery', async () => {
    for (const changed of [
      { ...snapshot, facilityId: 999 },
      { ...snapshot, capturedAt: '2026-07-24T10:05:00.000Z' },
    ]) {
      const readSnapshot = vi
        .fn()
        .mockResolvedValueOnce({ error: 'Failed to fetch' })
        .mockResolvedValueOnce({ snapshot: changed });
      expect(await capture({ readSnapshot })).toHaveProperty('error');
    }
  });

  it('moves only valid aggregate Ficha timings to the bundle, leaving the clinical snapshot clean', async () => {
    const result = await capture({
      readSnapshot: () =>
        Promise.resolve({
          snapshot,
          capturePhasesMs: {
            fichaContext: 4,
            fichaListsAndCatalog: 10,
            fichaPatientReads: 72,
            fichaDiagnosisCoding: 3,
            patientName: 'never-persist',
            fichaUnknown: 100,
          },
        }),
    });
    expect(result.ok).toBe(true);
    expect(result.snapshot).not.toHaveProperty('capturePhasesMs');
    expect(result.bundle?.captureTimingsMs).toMatchObject({
      fichaContext: 4,
      fichaListsAndCatalog: 10,
      fichaPatientReads: 72,
      fichaDiagnosisCoding: 3,
    });
    expect(JSON.stringify(result.bundle)).not.toContain('never-persist');
  });

  it('captures both ready sources and returns one temporal evidence bundle', async () => {
    await expect(capture()).resolves.toMatchObject({
      ok: true,
      snapshot,
      bundle: {
        id: 'sync-bundle-1',
        facilityId: 1342,
        dateStart: '2026-07-24',
        dateEnd: '2026-07-25',
        fichaMedicoCapturedAt: snapshot.capturedAt,
        gestionCamasCapturedAt: report.capturedAt,
        sourceSkewMs: 20_000,
        egresoRows: [],
      },
    });
  });

  it('allows an atomic capture for the immediately previous census day', async () => {
    await expect(
      capture({ dateStart: '2026-07-23', dateEnd: '2026-07-25' })
    ).resolves.toMatchObject({
      ok: true,
      bundle: { dateStart: '2026-07-23', dateEnd: '2026-07-25' },
    });
  });

  it('captures older historical targets without interpreting age as evidence', async () => {
    await expect(
      capture({ dateStart: '2026-07-17', dateEnd: '2026-07-25' })
    ).resolves.toMatchObject({
      ok: true,
      bundle: { dateStart: '2026-07-17', dateEnd: '2026-07-25' },
    });
    await expect(
      capture({ dateStart: '2026-06-01', dateEnd: '2026-07-25' })
    ).resolves.toMatchObject({
      ok: true,
      bundle: { dateStart: '2026-06-01' },
    });
  });

  it('keeps D-1 clinical available before the nursing handoff', async () => {
    // At 04:00 local, the active census is still 23 July and its D-1 is 22 July.
    const times = [new Date('2026-07-24T10:00:00.000Z'), new Date('2026-07-24T10:00:21.000Z')];
    await expect(
      capture({
        dateStart: '2026-07-22',
        dateEnd: '2026-07-25',
        now: () => times.shift() ?? new Date('2026-07-24T10:00:21.000Z'),
      })
    ).resolves.toMatchObject({
      ok: true,
      bundle: { dateStart: '2026-07-22', dateEnd: '2026-07-25' },
    });
  });

  it('accepts the new chronological day before the nursing handoff', async () => {
    // At 07:00 local, 23 July is still the clinical day but 24 July may already be created.
    const times = [new Date('2026-07-24T13:00:00.000Z'), new Date('2026-07-24T13:00:21.000Z')];
    await expect(
      capture({
        dateStart: '2026-07-24',
        dateEnd: '2026-07-25',
        now: () => times.shift() ?? new Date('2026-07-24T13:00:21.000Z'),
      })
    ).resolves.toMatchObject({
      ok: true,
      bundle: { dateStart: '2026-07-24', dateEnd: '2026-07-25' },
    });
  });

  it('does not read clinical data unless both tabs are ready', async () => {
    const readSnapshot = vi.fn();
    const readReport = vi.fn();
    const result = await capture({
      readHealth: vi.fn().mockResolvedValue({
        ...readyHealth,
        gestionCamas: { status: 'missing', message: 'Abre Gestión de Camas.' },
      }),
      readSnapshot,
      readReport,
    });

    expect(result).toEqual({ error: 'Abre Gestión de Camas.' });
    expect(readSnapshot).not.toHaveBeenCalled();
    expect(readReport).not.toHaveBeenCalled();
  });

  it('rejects a partial census even when both sessions are connected', async () => {
    await expect(
      capture({
        readSnapshot: vi.fn().mockResolvedValue({
          snapshot: { ...snapshot, isComplete: false },
        }),
      })
    ).resolves.toEqual({
      error: 'Ficha Médico entregó un censo parcial; no se inició la sincronización.',
    });
  });

  it('preserves a known Ficha timeout boundary while rejecting unknown markers', async () => {
    await expect(
      capture({
        readSnapshot: vi.fn().mockResolvedValue({
          error: 'Tiempo de espera agotado leyendo Rayen.',
          timeoutStage: 'ficha_main_relay',
        }),
      })
    ).resolves.toEqual({
      error: 'Tiempo de espera agotado leyendo Rayen.',
      timeoutStage: 'ficha_main_relay',
    });
    await expect(
      capture({
        readSnapshot: vi.fn().mockResolvedValue({ error: 'fallo', timeoutStage: 'bed-123' }),
      })
    ).resolves.toEqual({ error: 'fallo' });
  });

  it('explains per-patient clinical read failures without applying partial data', async () => {
    await expect(
      capture({
        readSnapshot: vi.fn().mockResolvedValue({
          snapshot: {
            ...snapshot,
            isComplete: false,
            clinicalCoverage: {
              total: 18,
              completed: 16,
              errors: 2,
              headerErrors: 1,
              diagnosisErrors: 1,
              isolationErrors: 0,
            },
          },
        }),
      })
    ).resolves.toEqual({
      error:
        'Ficha Médico entregó un censo parcial; no se inició la sincronización. Fallaron lecturas clínicas de 2 de 18 pacientes.',
    });
  });

  it('rejects different facilities and temporally torn reads', async () => {
    await expect(
      capture({
        readReport: vi.fn().mockResolvedValue({ ...report, facilityId: 999 }),
      })
    ).resolves.toEqual({
      error: 'Ficha Médico y Gestión de Camas no corresponden al mismo establecimiento.',
    });

    await expect(
      capture({
        readReport: vi.fn().mockResolvedValue({
          ...report,
          capturedAt: new Date(
            Date.parse(snapshot.capturedAt) + runtime.MAX_SOURCE_SKEW_MS + 1
          ).toISOString(),
        }),
      })
    ).resolves.toEqual({
      error: 'Las fuentes fueron capturadas con demasiado desfase; vuelve a sincronizar.',
    });
  });

  it('rejects a source that disconnects during capture', async () => {
    const readHealth = vi
      .fn()
      .mockResolvedValueOnce(readyHealth)
      .mockResolvedValueOnce({
        ...readyHealth,
        fichaMedico: { status: 'stale', message: 'La sesión de Ficha Médico venció.' },
      });

    await expect(capture({ readHealth })).resolves.toEqual({
      error: 'Una fuente se desconectó durante la captura. La sesión de Ficha Médico venció.',
    });
  });

  it('rejects every capture that crosses local midnight', async () => {
    const times = [new Date('2026-07-25T05:59:59.000Z'), new Date('2026-07-25T06:00:01.000Z')];
    await expect(
      capture({
        dateStart: '2026-07-23',
        dateEnd: '2026-07-25',
        now: () => times.shift() ?? new Date('2026-07-25T06:00:01.000Z'),
      })
    ).resolves.toEqual({
      error:
        'El día cambió durante la captura. Vuelve a sincronizar para conservar una referencia temporal única.',
    });
  });

  it('rejects a capture that crosses the nursing handoff on the same calendar day', async () => {
    // Friday in Rapa Nui: the clinical day changes from Thursday to Friday at 08:00.
    const times = [new Date('2026-07-24T13:59:59.000Z'), new Date('2026-07-24T14:00:01.000Z')];
    await expect(
      capture({
        dateStart: '2026-07-23',
        dateEnd: '2026-07-25',
        now: () => times.shift() ?? new Date('2026-07-24T14:00:01.000Z'),
      })
    ).resolves.toEqual({
      error:
        'El turno de enfermería cambió durante la captura. Vuelve a sincronizar para conservar un único corte temporal.',
    });
  });

  it('rejects unavailable egreso evidence and malformed ranges', async () => {
    await expect(
      capture({
        readReport: vi.fn().mockResolvedValue({ error: 'Reporte no disponible.' }),
      })
    ).resolves.toEqual({ error: 'Reporte no disponible.' });

    await expect(capture({ dateStart: '24-07-2026' })).resolves.toEqual({
      error: 'El intervalo solicitado para sincronizar no es válido.',
    });
    await expect(capture({ dateStart: '2026-07-25', dateEnd: '2026-07-24' })).resolves.toEqual({
      error: 'El intervalo solicitado para sincronizar no es válido.',
    });
    await expect(capture({ dateEnd: '2026-07-31' })).resolves.toEqual({
      error: 'El intervalo solicitado para sincronizar no es válido.',
    });
    await expect(
      capture({ dateStart: '2026-02-31', dateEnd: '2026-07-25' })
    ).resolves.toHaveProperty('error');
  });
});
