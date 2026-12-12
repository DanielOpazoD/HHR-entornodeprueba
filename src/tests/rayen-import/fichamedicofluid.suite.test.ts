import '~/eloisa-extension/fichamedico/fichamedico-fluid-balance-runtime.js';
import '~/eloisa-extension/fichamedico/fichamedico-manual-patient-code-runtime.js';
import '~/eloisa-extension/contratos/clinical-read-error-contract.js';
import '~/eloisa-extension/fichamedico/fichamedico-read-resilience.js';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('fichamedicoFluidBalanceRuntime', () => {
  const { create } = (
    globalThis as typeof globalThis & {
      HhrFichaMedicoFluidBalanceRuntime: {
        create: (deps: Record<string, unknown>) => {
          fetchFluidBalance: (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
        };
      };
    }
  ).HhrFichaMedicoFluidBalanceRuntime;
  const input = { encId: '123456', fecha: '2026-11-04', sender: { tab: { id: 7 } } };
  const runtime = (data: unknown = [], role = 'Enfermera(o)') => {
    const deps = {
      authorize: vi.fn().mockResolvedValue(true),
      resolveSession: vi.fn().mockResolvedValue({
        info: { role, practitionerId: '77' },
      }),
      readJson: vi.fn().mockResolvedValue({ status: 200, data }),
      classify: () => 'source_unavailable',
    };
    return { deps, read: create(deps).fetchFluidBalance };
  };
  describe('Eloísa balance runtime', () => {
    it.each(['Enfermera(o)', 'Médico'])(
      'reads all authors with reader access for %s',
      async role => {
        const { deps, read } = runtime(
          [
            {
              id: 1,
              regDatetime: '2026-11-04T10:00:00-05:00',
              hydBalType: 'IN',
              inputQuantity: 100,
              authorHealthCarePractitionerRoleName: 'TENS',
              patientName: 'Sintético',
            },
          ],
          role
        );
        const result = await read(input);
        const request = deps.readJson.mock.calls[0]?.[0];
        expect(request.path).toContain(`/123456/${role === 'Médico' ? '1' : '2'}/77?`);
        const params = new URL(request.path, 'https://synthetic.example').searchParams;
        expect(params.get('type')).toBe('');
        expect(params.get('itemId')).toBe('');
        expect(params.get('dateTimeFrom')).toBe('2026-11-03T00:00:00');
        expect(params.get('dateTimeTo')).toBe('2026-11-05T23:59:59');
        expect(result).toEqual({
          censusDate: input.fecha,
          entries: [
            {
              id: 1,
              regDatetime: '2026-11-04T10:00:00-05:00',
              hydBalType: 'IN',
              inputQuantity: 100,
            },
          ],
        });
      }
    );
    it('rejects unauthorized episodes before reading clinical data', async () => {
      const { deps, read } = runtime();
      deps.authorize.mockResolvedValue(false);
      expect(await read(input)).toMatchObject({ errorCode: 'episode_not_authorized' });
      expect(deps.readJson).not.toHaveBeenCalled();
    });
    it.each([{}, null, [null], ['bad']])(
      'does not turn an invalid body into an empty balance: %j',
      async body => {
        expect(await runtime(body).read(input)).toMatchObject({ errorCode: 'invalid_response' });
      }
    );
    it('distinguishes a failed request from an authoritative empty response', async () => {
      const { deps, read } = runtime();
      deps.readJson.mockRejectedValueOnce(new Error('offline'));
      expect(await read(input)).toMatchObject({ errorCode: 'source_unavailable' });
      expect(await read(input)).toEqual({ entries: [], censusDate: input.fecha });
      deps.readJson.mockResolvedValue({ status: 204, data: null });
      expect(await read(input)).toEqual({ entries: [], censusDate: input.fecha });
    });
  });
});

describe('fichamedicoManualPatientCodeRuntime', () => {
  type RuntimeFactory = {
    create: (
      dependencies: Record<string, unknown>
    ) => (request: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };

  const factory = (
    globalThis as typeof globalThis & {
      HhrFichaMedicoManualPatientCodeRuntime: RuntimeFactory;
    }
  ).HhrFichaMedicoManualPatientCodeRuntime;

  describe('manual patient code background runtime', () => {
    it('revalidates the active episode and uses authenticated readers without writing Eloísa', async () => {
      const createCode = vi.fn().mockResolvedValue('HHR-PACIENTE-2.payload.checksum');
      const runtime = factory.create({
        resolveSession: vi.fn().mockResolvedValue({ info: { authenticated: true } }),
        fetchActiveEncounterRows: vi.fn().mockResolvedValue({ rows: [{ id: 91 }] }),
        fetchPatientHeader: vi.fn().mockResolvedValue({ firstGivenName: 'Ana' }),
        fetchDeviceEvidence: vi.fn().mockResolvedValue({ entries: [{ name: 'VVP' }] }),
        normalizePatient: vi.fn().mockReturnValue({ encounterId: '91', firstGivenName: 'Ana' }),
        clinicalDayAt: vi.fn().mockReturnValue('2026-08-28'),
        codeContract: {
          buildPayload: vi.fn().mockReturnValue({ version: 2, encounterId: '91' }),
          createCode,
        },
        cryptoApi: {},
        now: () => Date.parse('2026-08-28T20:15:00.000Z'),
      });

      await expect(runtime({ encId: '91', sender: { tab: { id: 3 } } })).resolves.toEqual({
        ok: true,
        code: 'HHR-PACIENTE-2.payload.checksum',
        formatVersion: 2,
      });
      expect(createCode).toHaveBeenCalledTimes(1);
    });

    it('preserves the normalized biological sex when the header and row omit direct labels', async () => {
      const buildPayload = vi.fn().mockReturnValue({ version: 2, encounterId: '91' });
      const runtime = factory.create({
        resolveSession: vi.fn().mockResolvedValue({ info: { authenticated: true } }),
        fetchActiveEncounterRows: vi.fn().mockResolvedValue({ rows: [{ id: 91 }] }),
        fetchPatientHeader: vi.fn().mockResolvedValue({ firstGivenName: 'Ana' }),
        fetchDeviceEvidence: vi.fn().mockResolvedValue({ entries: [] }),
        normalizePatient: vi.fn().mockReturnValue({
          encounterId: '91',
          firstGivenName: 'Ana',
          gender: 'Femenino',
        }),
        clinicalDayAt: vi.fn().mockReturnValue('2026-08-28'),
        codeContract: { buildPayload, createCode: vi.fn().mockResolvedValue('code') },
        cryptoApi: {},
        now: () => Date.parse('2026-08-28T20:15:00.000Z'),
      });

      await runtime({ encId: '91' });

      expect(buildPayload).toHaveBeenCalledWith(
        expect.objectContaining({
          patient: expect.objectContaining({ gender: 'Femenino' }),
        })
      );
    });

    it('fails closed when the selected encounter is no longer active', async () => {
      const fetchPatientHeader = vi.fn();
      const runtime = factory.create({
        resolveSession: vi.fn().mockResolvedValue({ info: {} }),
        fetchActiveEncounterRows: vi.fn().mockResolvedValue({ rows: [{ id: 92 }] }),
        fetchPatientHeader,
        fetchDeviceEvidence: vi.fn(),
        normalizePatient: vi.fn(),
        clinicalDayAt: vi.fn(),
        codeContract: {},
        cryptoApi: {},
        now: Date.now,
      });

      await expect(runtime({ encId: '91' })).resolves.toMatchObject({
        error: expect.stringMatching(/ya no figura/i),
      });
      expect(fetchPatientHeader).not.toHaveBeenCalled();
    });

    it('fails closed when device evidence cannot be read', async () => {
      const buildPayload = vi.fn();
      const runtime = factory.create({
        resolveSession: vi.fn().mockResolvedValue({ info: { authenticated: true } }),
        fetchActiveEncounterRows: vi.fn().mockResolvedValue({ rows: [{ id: 91 }] }),
        fetchPatientHeader: vi.fn().mockResolvedValue({ firstGivenName: 'Ana' }),
        fetchDeviceEvidence: vi
          .fn()
          .mockResolvedValue({ error: 'No se pudieron leer dispositivos.' }),
        normalizePatient: vi.fn().mockReturnValue({ encounterId: '91', firstGivenName: 'Ana' }),
        clinicalDayAt: vi.fn().mockReturnValue('2026-08-28'),
        codeContract: { buildPayload },
        cryptoApi: {},
        now: Date.now,
      });

      await expect(runtime({ encId: '91' })).resolves.toEqual({
        error: 'No se pudieron leer dispositivos.',
      });
      expect(buildPayload).not.toHaveBeenCalled();
    });
  });
});

describe('fichamedicoReadResilience', () => {
  type Reader = {
    read: () => Promise<unknown>;
    isReadBlocked: () => boolean;
    getLastFailure: () => { at: number; message: string } | null;
  };

  type Resilience = {
    READ_BLOCK_TTL_MS: number;
    readSession: (
      read: (signal?: AbortSignal) => Promise<unknown>,
      timeoutMs?: number
    ) => Promise<unknown>;
    isNetworkFailure: (error: unknown) => boolean;
    describeNetworkFailure: (error: unknown, url: string) => Error;
    createSelfHealingReader: (input: {
      readOnce: () => Promise<unknown>;
      rebind: () => void;
      now?: () => number;
      blockTtlMs?: number;
    }) => Reader;
    describeSessionStatus: (input: { sessionReady: boolean; readBlocked: boolean }) => {
      ready: boolean;
      message: string;
    };
  };

  const resilience = (globalThis as unknown as { HhrFichaMedicoReadResilience: Resilience })
    .HhrFichaMedicoReadResilience;

  describe('HhrFichaMedicoReadResilience', () => {
    it('bounds a stalled response body and aborts without accepting late data', async () => {
      vi.useFakeTimers();
      try {
        let requestSignal: AbortSignal | undefined;
        let finishBody: (value: unknown) => void = () => undefined;
        const body = new Promise(resolve => {
          finishBody = resolve;
        });
        const pending = resilience.readSession(async signal => {
          requestSignal = signal;
          const response = await Promise.resolve({ ok: true, json: () => body });
          return response.json();
        });
        const rejected = expect(pending).rejects.toThrow(/tiempo de espera/);
        await vi.advanceTimersByTimeAsync(3000);
        await rejected;
        expect(requestSignal?.aborted).toBe(true);
        finishBody({ obsolete: true });
        await expect(resilience.readSession(async () => ({ current: true }))).resolves.toEqual({
          current: true,
        });
        expect(vi.getTimerCount()).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('reconoce fallos de red por mensaje (Chrome, Firefox, Safari) y no confunde errores HTTP', () => {
      expect(resilience.isNetworkFailure(new TypeError('Failed to fetch'))).toBe(true);
      expect(
        resilience.isNetworkFailure(new Error('NetworkError when attempting to fetch resource.'))
      ).toBe(true);
      expect(resilience.isNetworkFailure(new Error('Load failed'))).toBe(true);
      expect(resilience.isNetworkFailure(new Error('500 en /encounter/list/filter'))).toBe(false);
      expect(resilience.isNetworkFailure('texto suelto')).toBe(false);
    });

    it('describe el fallo conservando el mensaje original y el endpoint sin query ni ids numéricos', () => {
      const described = resilience.describeNetworkFailure(
        new TypeError('Failed to fetch'),
        'https://fichamedicoback.rayensalud.cl/encounter/list/filter?facilityId=1342&filterType=3'
      );
      expect(described.message).toBe(
        'Failed to fetch al consultar https://fichamedicoback.rayensalud.cl/encounter/list/filter'
      );
      // Un id de episodio nunca debe salir del MAIN world dentro de un texto de error.
      expect(
        resilience.describeNetworkFailure(
          new TypeError('Failed to fetch'),
          'https://fichamedicoback.rayensalud.cl/api/encounter/patientHeaderData/144403/false'
        ).message
      ).toBe(
        'Failed to fetch al consultar https://fichamedicoback.rayensalud.cl/api/encounter/patientHeaderData/{id}/false'
      );
    });

    it('reintenta una sola vez cuando re-anclar cambió algo, y una lectura exitosa limpia el bloqueo', async () => {
      const calls: string[] = [];
      let attempt = 0;
      const reader = resilience.createSelfHealingReader({
        readOnce: async () => {
          attempt += 1;
          calls.push(`read-${attempt}`);
          if (attempt === 1) throw new TypeError('Failed to fetch');
          return { ok: attempt };
        },
        rebind: () => {
          calls.push('rebind');
          return true;
        },
      });

      await expect(reader.read()).resolves.toEqual({ ok: 2 });
      expect(calls).toEqual(['read-1', 'rebind', 'read-2']);
      expect(reader.isReadBlocked()).toBe(false);
    });

    it('no repite una petición idéntica: si re-anclar no cambia nada, recuerda el fallo sin reintentar', async () => {
      let attempts = 0;
      const reader = resilience.createSelfHealingReader({
        readOnce: async () => {
          attempts += 1;
          throw new TypeError('Failed to fetch');
        },
        rebind: () => false,
      });

      await expect(reader.read()).rejects.toThrow('Failed to fetch');
      expect(attempts).toBe(1);
      expect(reader.isReadBlocked()).toBe(true);
    });

    it('si el reintento también falla en red, recuerda el fallo y bloquea la salud hasta la próxima lectura buena', async () => {
      let failing = true;
      const reader = resilience.createSelfHealingReader({
        readOnce: async () => {
          if (failing) throw new TypeError('Failed to fetch al consultar https://x/encounter');
          return { ok: true };
        },
        rebind: () => true,
        now: () => 1_700_000_000_000,
      });

      await expect(reader.read()).rejects.toThrow('Failed to fetch');
      expect(reader.isReadBlocked()).toBe(true);
      expect(reader.getLastFailure()).toEqual({
        at: 1_700_000_000_000,
        message: 'Failed to fetch al consultar https://x/encounter',
      });
      expect(resilience.describeSessionStatus({ sessionReady: true, readBlocked: true })).toEqual({
        ready: false,
        message: expect.stringContaining('Recarga la pestaña (Cmd+R)'),
      });

      failing = false;
      await expect(reader.read()).resolves.toEqual({ ok: true });
      expect(reader.isReadBlocked()).toBe(false);
      expect(resilience.describeSessionStatus({ sessionReady: true, readBlocked: false })).toEqual({
        ready: true,
        message: 'Ficha Médico disponible. Sesión clínica vigente.',
      });
    });

    it('el bloqueo de salud caduca solo (2 min) para no atrapar al operador tras un fallo transitorio', async () => {
      let clock = 1_000_000;
      const reader = resilience.createSelfHealingReader({
        readOnce: async () => {
          throw new TypeError('Failed to fetch');
        },
        rebind: () => true,
        now: () => clock,
      });

      await expect(reader.read()).rejects.toThrow('Failed to fetch');
      expect(reader.isReadBlocked()).toBe(true);
      clock += resilience.READ_BLOCK_TTL_MS - 1;
      expect(reader.isReadBlocked()).toBe(true);
      clock += 1;
      expect(reader.isReadBlocked()).toBe(false);
      // El fallo sigue registrado para diagnóstico aunque ya no bloquee.
      expect(reader.getLastFailure()?.message).toBe('Failed to fetch');
    });

    it('un error HTTP no reintenta ni bloquea; una sesión ausente sigue siendo la causa principal', async () => {
      let attempts = 0;
      const reader = resilience.createSelfHealingReader({
        readOnce: async () => {
          attempts += 1;
          throw new Error('401 en /encounter/list/filter');
        },
        rebind: () => {
          throw new Error('no debe re-anclar ante un error HTTP');
        },
      });

      await expect(reader.read()).rejects.toThrow('401');
      expect(attempts).toBe(1);
      expect(reader.isReadBlocked()).toBe(false);
      expect(resilience.describeSessionStatus({ sessionReady: false, readBlocked: true })).toEqual({
        ready: false,
        message: 'La sesión clínica de Ficha Médico no está disponible.',
      });
    });
  });
});

describe('foreignPatientIdentitySync', () => {
  const reference = new Date('2026-10-17T15:00:00-05:00');
  const encounter = (run: string): RayenEncounter => ({
    encounterId: '140001',
    run,
    firstGivenName: 'Paciente',
    firstFamilyName: 'Sintético',
    room: 'R2',
    bed: 'R2',
    admissionDatetime: '2026-10-17T10:00:00-05:00',
    diagnosis: 'Diagnóstico sintético',
  });
  const record = (patient?: PatientData): DailyRecord => ({
    date: '2026-10-17',
    beds: patient ? { R2: patient } : {},
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: '',
  });
  const synchronize = (current: DailyRecord, source: RayenEncounter) => {
    const { diff } = planRayenCensusImport({
      current,
      snapshot: { capturedAt: reference.toISOString(), facilityId: 1342, encounters: [source] },
      reference,
    });
    const result = applyCensusImportDiff(current, diff, {
      now: reference,
      idFactory: () => 'synthetic-movement',
      syncRunId: 'synthetic-sync',
    });
    return { diff, result };
  };

  describe('passport identity across repeated census synchronizations', () => {
    it('repairs a previously truncated passport for the exact episode and converges', () => {
      let current = record({
        ...EMPTY_PATIENT,
        bedId: 'R2',
        patientName: 'Paciente Sintético',
        clinicalEpisodeId: '140001',
        rut: '987.654-3',
        documentType: 'RUT',
        handoffNote: 'Texto corregido en HHR',
      });
      const source = encounter('E9876543');
      for (let pass = 0; pass < 3; pass += 1) {
        const { diff, result } = synchronize(current, source);
        expect(diff.conflicts).toEqual([]);
        expect(result.skipped).toEqual([]);
        expect(result.record.beds.R2).toMatchObject({
          rut: 'E9876543',
          documentType: 'Pasaporte',
          handoffNote: 'Texto corregido en HHR',
        });
        if (pass > 0) expect(diff.updates).toEqual([]);
        current = result.record;
      }
    });

    it('keeps a known numeric passport when the bridge provides no document type', () => {
      const first = synchronize(record(), encounter('9876543')).result.record;
      first.beds.R2 = { ...first.beds.R2, rut: '9876543', documentType: 'Pasaporte' };
      const { diff, result } = synchronize(first, encounter('9876543'));
      expect(result.record.beds.R2).toMatchObject({ rut: '9876543', documentType: 'Pasaporte' });
      expect(diff.updates).toEqual([]);
    });

    it.each([undefined, 'Pasaporte'] as const)(
      'links a legacy numeric passport with compatible source type %s',
      documentType => {
        const source = { ...encounter('123456785'), documentType };
        const occupant: PatientData = {
          ...EMPTY_PATIENT,
          bedId: 'R2',
          patientName: 'Paciente Sintético',
          rut: source.run,
          documentType: 'Pasaporte',
          admissionDate: '2026-10-17',
          admissionTime: '10:00',
          handoffNote: 'Entrega del mismo paciente',
        };
        const { diff, result } = synchronize(record(occupant), source);
        expect(diff.conflicts).toEqual([]);
        expect(result.record.beds.R2).toMatchObject({
          clinicalEpisodeId: source.encounterId,
          documentType: 'Pasaporte',
          pathology: source.diagnosis,
          handoffNote: occupant.handoffNote,
        });
      }
    );

    it('does not match a legacy passport to another identifier with the same digits', () => {
      const current = record({
        ...EMPTY_PATIENT,
        bedId: 'R2',
        patientName: 'Otra persona',
        rut: 'A9876543',
        documentType: 'Pasaporte',
        admissionDate: '2026-10-17',
        admissionTime: '10:00',
      });
      const { diff, result } = synchronize(current, encounter('B9876543'));
      expect(diff.conflicts).not.toEqual([]);
      expect(result.record.beds.R2).toMatchObject({ rut: 'A9876543', patientName: 'Otra persona' });
    });

    it.each([
      ['Pasaporte', 'RUT'],
      ['RUT', 'Pasaporte'],
    ] as const)(
      'keeps a legacy %s separate from an explicit %s with the same digits',
      (stored, incoming) => {
        const occupant: PatientData = {
          ...EMPTY_PATIENT,
          bedId: 'R2',
          patientName: 'Paciente local',
          rut: '123456785',
          documentType: stored,
          pathology: 'Diagnóstico local',
          handoffNote: 'Entrega del paciente local',
        };
        const source = { ...encounter('123456785'), documentType: incoming };
        const { diff, result } = synchronize(record(occupant), source);
        expect(diff.conflicts).toContainEqual(
          expect.objectContaining({ bedId: 'R2', code: 'occupied-local-bed' })
        );
        expect(diff.updates).toEqual([]);
        expect(result.record.beds.R2).toEqual(occupant);
      }
    );
  });
});
