import '~/eloisa-extension/contratos/clinical-read-error-contract.js';
import '~/eloisa-extension/censo/capture-read-recovery.js';
import '~/eloisa-extension/censo/census-sync-horizon-runtime.js';
import '~/eloisa-extension/clinico/clinical-day-runtime.js';
import '~/eloisa-extension/fichamedico/fichamedico-read-resilience.js';
import '~/eloisa-extension/censo/rayen-sync-bundle-runtime.js';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { buildRayenStructuralPersistenceBase } from '@/features/rayen-import/domain/rayenStructuralPersistenceBase';
import { areRayenStructuralPlansEquivalent } from '@/features/rayen-import/workflow/confirmRayenImport';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('rayenStructuralPersistenceClinicalDerived', () => {
  const date = '2026-11-02';
  const marker = { version: 1, generation: 'gen_synthetic_a' };
  const vitalSignsHistory = [
    { recordedDate: date, recordedAt: `${date}T08:00:00`, heartRate: 80, author: 'local-copy' },
  ];
  const clinicalSyncCheckpoint = { version: 3, fingerprintVersion: 1, sources: {} };

  const patient = (extra: Partial<PatientData> = {}): PatientData =>
    ({
      bedId: 'R4',
      patientName: 'Paciente sintético',
      rut: '11.111.111-1',
      admissionDate: date,
      clinicalEpisodeId: 'ep_synthetic_a',
      isBlocked: false,
      bedMode: 'Cama',
      devices: [],
      ...extra,
    }) as PatientData;

  const record = (beds: DailyRecord['beds'], lastUpdated: string, extra = {}): DailyRecord =>
    ({
      date,
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated,
      ...extra,
    }) as DailyRecord;

  const emptyDiff = {
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
  } as CensusImportDiff;

  // A newer pending local copy taken before the split: a new note plus the old embedded copies.
  const pendingLocal = record(
    {
      R4: patient({
        medicalHandoffNote: 'Nota local pendiente',
        vitalSignsHistory,
        clinicalSyncCheckpoint,
      } as Partial<PatientData>),
    },
    `${date}T20:01:00.000Z`,
    { meta: { revision: 3 } }
  );

  const build = (authoritative: DailyRecord) =>
    buildRayenStructuralPersistenceBase(authoritative, pendingLocal, emptyDiff, {
      localWriteState: 'active',
    });

  describe('buildRayenStructuralPersistenceBase on a split day', () => {
    it('keeps the local note but takes the moved fields, marker and meta from the authoritative day', () => {
      const base = build(
        record({ R4: patient() }, `${date}T20:00:00.000Z`, {
          clinicalDerivedLayout: marker,
          meta: { revision: 9 },
        })
      );

      expect(base.beds.R4?.medicalHandoffNote).toBe('Nota local pendiente');
      expect(base.beds.R4).not.toHaveProperty('vitalSignsHistory');
      expect(base.beds.R4).not.toHaveProperty('clinicalSyncCheckpoint');
      expect(base).toMatchObject({ clinicalDerivedLayout: marker, meta: { revision: 9 } });
    });

    it('keeps the local embedded copies on an unmarked day, as before', () => {
      const base = build(record({ R4: patient() }, `${date}T20:00:00.000Z`));

      expect(base.beds.R4).toMatchObject({ vitalSignsHistory, clinicalSyncCheckpoint });
      expect(base).not.toHaveProperty('clinicalDerivedLayout');
    });
  });
});

describe('rayenStructuralPersistenceRemoval', () => {
  const patient = (bedId: string, clinicalEpisodeId: string): PatientData => ({
    ...EMPTY_PATIENT,
    bedId,
    patientName: 'Paciente sanitizado',
    rut: `ID-${clinicalEpisodeId}`,
    admissionDate: '2026-08-17',
    clinicalEpisodeId,
  });

  const record = (beds: DailyRecord['beds'], lastUpdated: string): DailyRecord => ({
    date: '2026-08-17',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated,
  });

  it('accepts a pending outbox that already removed a reviewed collision candidate', () => {
    const selected = patient('R4', 'episode-selected');
    const other = patient('R1', 'episode-other');
    const authoritative = record({ R4: selected, R1: other }, '2026-08-17T20:00:00.000Z');
    const local = record({ R4: selected }, '2026-08-17T20:01:00.000Z');
    const diff = {
      admissions: [],
      updates: [],
      moves: [],
      discharges: [],
      pendingAdministrativeDischarges: [],
      conflicts: [],
      unchangedCount: 0,
      summary: {
        admissions: 0,
        updates: 0,
        moves: 0,
        discharges: 0,
        pendingAdministrativeDischarges: 0,
        conflicts: 0,
        unchanged: 0,
      },
      bedOccupancyCollisions: [
        {
          id: 'collision-r1',
          bedId: 'R1',
          availableAlternativeBedIds: [],
          candidates: [
            {
              clinicalEpisodeId: 'episode-selected',
              sourceKind: 'medical-surgical',
              currentBedId: 'R4',
              patient: selected,
              source: { encounterId: 'episode-selected' } as never,
            },
            {
              clinicalEpisodeId: 'episode-other',
              sourceKind: 'cma',
              currentBedId: 'R1',
              patient: other,
              source: { encounterId: 'episode-other' } as never,
            },
          ],
        },
      ],
      bedOccupancyCollisionResolutions: [
        {
          collisionId: 'collision-r1',
          selectedEpisodeId: 'episode-selected',
          otherDisposition: { kind: 'remove' },
        },
      ],
    } as CensusImportDiff;

    const base = buildRayenStructuralPersistenceBase(authoritative, local, diff, {
      localWriteState: 'active',
    });

    expect(base.beds.R4?.clinicalEpisodeId).toBe('episode-selected');
    expect(base.beds.R1?.clinicalEpisodeId).toBe('episode-other');
  });
});

describe('rayenStructuralPlanEquivalence', () => {
  const structuralDiff = (overrides: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
    ...overrides,
  });

  describe('reviewed structural plan equivalence', () => {
    it('ignores audit-only unchanged counters while preserving the reviewed operations', () => {
      expect(
        areRayenStructuralPlansEquivalent(
          structuralDiff({ unchangedCount: 1 }),
          structuralDiff({ unchangedCount: 9 })
        )
      ).toBe(true);
    });

    it('detects a newly introduced admission before a CAS retry', () => {
      expect(
        areRayenStructuralPlansEquivalent(
          structuralDiff(),
          structuralDiff({
            admissions: [
              {
                bedId: 'H1C1',
                patient: { patientName: 'Paciente nuevo' } as never,
                isCma: false,
              },
            ],
          })
        )
      ).toBe(false);
    });
  });
});

describe('rayenSyncBundleAfterCheck', () => {
  const runtime = (
    globalThis as typeof globalThis & {
      HhrRayenSyncBundleRuntime: {
        capture: (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
      };
    }
  ).HhrRayenSyncBundleRuntime;

  const ready = {
    fichaMedico: { status: 'ready', message: 'Ficha Médico disponible.' },
    gestionCamas: { status: 'ready', message: 'Gestión de Camas disponible.' },
  };

  const captureWithHealthAfter = (after: Record<string, unknown>) => {
    const times = [new Date('2026-07-24T18:00:00.000Z'), new Date('2026-07-24T18:00:21.000Z')];
    return runtime.capture({
      dateStart: '2026-07-24',
      dateEnd: '2026-07-25',
      readHealth: vi.fn().mockResolvedValueOnce(ready).mockResolvedValueOnce(after),
      readFichaScope: vi.fn().mockResolvedValue('1342:3:5'),
      readSnapshot: vi.fn().mockResolvedValue({
        snapshot: {
          capturedAt: '2026-07-24T10:00:00.000Z',
          facilityId: 1342,
          encounters: [],
          isComplete: true,
        },
      }),
      readReport: vi.fn().mockResolvedValue({
        ok: true,
        rows: [],
        facilityId: 1342,
        capturedAt: '2026-07-24T10:00:20.000Z',
      }),
      now: () => times.shift() ?? new Date('2026-07-24T18:00:21.000Z'),
      idFactory: () => 'sync-bundle-after',
    });
  };

  describe('Rayen capture after both sources were read', () => {
    it('keeps the capture when the sleeping Gestión de Camas tab no longer answers: its report is already in', async () => {
      const result = await captureWithHealthAfter({
        ...ready,
        gestionCamas: {
          status: 'stale',
          message: 'La pestaña de Gestión de Camas no respondió a la comprobación.',
        },
      });

      expect(result).toEqual(
        expect.objectContaining({
          ok: true,
          bundle: expect.objectContaining({ id: 'sync-bundle-after' }),
        })
      );
    });

    it('still rejects the capture when Ficha Médico disconnected, since its tab did the reading', async () => {
      await expect(
        captureWithHealthAfter({
          ...ready,
          fichaMedico: { status: 'stale', message: 'La sesión de Ficha Médico venció.' },
        })
      ).resolves.toEqual({
        error: 'Una fuente se desconectó durante la captura. La sesión de Ficha Médico venció.',
      });
    });
  });
});

describe('rayenSyncBundleReadBlock', () => {
  type Health = Record<string, { status: string; message: string }>;

  const globals = globalThis as typeof globalThis & {
    HhrRayenSyncBundleRuntime: {
      capture: (input: Record<string, unknown>) => Promise<Record<string, unknown>>;
    };
    HhrFichaMedicoReadResilience: {
      describeSessionStatus: (input: Record<string, unknown>) => {
        ready: boolean;
        message: string;
      };
    };
  };

  const ready: Health = {
    fichaMedico: { status: 'ready', message: 'Ficha Médico disponible.' },
    gestionCamas: { status: 'ready', message: 'Gestión de Camas disponible.' },
  };

  // The exact health a signed-in Ficha Médico tab reports during its read block.
  const readBlocked: Health = {
    ...ready,
    fichaMedico: {
      status: 'stale',
      message: globals.HhrFichaMedicoReadResilience.describeSessionStatus({
        sessionReady: true,
        readBlocked: true,
      }).message,
    },
  };

  const snapshot = {
    snapshot: {
      capturedAt: '2026-07-24T10:00:00.000Z',
      facilityId: 1342,
      encounters: [],
      isComplete: true,
    },
  };

  const capture = (
    healths: Health[],
    readSnapshot: () => Promise<unknown>,
    extra: Record<string, unknown> = {}
  ) => {
    const times = [new Date('2026-07-24T18:00:00.000Z'), new Date('2026-07-24T18:00:21.000Z')];
    const readHealth = vi.fn();
    healths.forEach(health => readHealth.mockResolvedValueOnce(health));
    return globals.HhrRayenSyncBundleRuntime.capture({
      dateStart: '2026-07-24',
      dateEnd: '2026-07-25',
      readHealth,
      readFichaScope: vi.fn().mockResolvedValue('1342:3:5'),
      readSnapshot,
      readReport: vi.fn().mockResolvedValue({
        ok: true,
        rows: [],
        facilityId: 1342,
        capturedAt: '2026-07-24T10:00:20.000Z',
      }),
      now: () => times.shift() ?? new Date('2026-07-24T18:00:21.000Z'),
      idFactory: () => 'sync-bundle-read-block',
      ...extra,
    });
  };

  describe('Rayen capture while Ficha Médico is in its read block', () => {
    afterEach(() => vi.useRealTimers());

    it('reads anyway; once the network is back the read clears the block and the sync completes', async () => {
      const readSnapshot = vi.fn().mockResolvedValue(snapshot);

      const result = await capture([readBlocked, ready], readSnapshot);

      expect(readSnapshot).toHaveBeenCalledTimes(1);
      expect(result).toEqual(
        expect.objectContaining({
          ok: true,
          bundle: expect.objectContaining({ id: 'sync-bundle-read-block' }),
        })
      );
    });

    it('retries once after a brief pause when attempt 1 leaves Ficha Médico read-blocked and recovers', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const readSnapshot = vi
        .fn()
        .mockResolvedValueOnce({
          error:
            'No se pudo leer Rayen. Detalle: Failed to fetch al consultar https://example.invalid/census',
        })
        .mockResolvedValueOnce(snapshot);

      const pending = capture([ready, readBlocked, ready], readSnapshot);
      await vi.advanceTimersByTimeAsync(1199);
      expect(readSnapshot).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;

      expect(readSnapshot).toHaveBeenCalledTimes(2);
      expect(result).toEqual(
        expect.objectContaining({
          ok: true,
          bundle: expect.objectContaining({ id: 'sync-bundle-read-block', captureRetries: 1 }),
        })
      );
    });

    it('retries once while read-blocked and preserves the real endpoint failure when the network stays down', async () => {
      const networkError =
        'No se pudo leer Rayen. Detalle: Failed to fetch al consultar https://example.invalid/census';
      const readSnapshot = vi.fn().mockResolvedValue({ error: networkError });

      const result = await capture([readBlocked, readBlocked], readSnapshot, { retryDelayMs: 0 });

      expect(readSnapshot).toHaveBeenCalledTimes(2);
      expect(result.ok).toBeUndefined();
      expect(result.error).toBe(networkError);
      expect(result.captureRetries).toBe(1);
    });

    it('does not read when Ficha Médico is unavailable for any other reason', async () => {
      const readSnapshot = vi.fn().mockResolvedValue(snapshot);

      const result = await capture(
        [
          {
            ...ready,
            fichaMedico: { status: 'stale', message: 'La sesión de Ficha Médico venció.' },
          },
        ],
        readSnapshot
      );

      expect(readSnapshot).not.toHaveBeenCalled();
      expect(result).toEqual({ error: 'La sesión de Ficha Médico venció.' });
    });

    it('does not read when Gestión de Camas is also unavailable', async () => {
      const readSnapshot = vi.fn().mockResolvedValue(snapshot);

      const result = await capture(
        [
          {
            ...readBlocked,
            gestionCamas: { status: 'missing', message: 'Abre Gestión de Camas.' },
          },
        ],
        readSnapshot
      );

      expect(readSnapshot).not.toHaveBeenCalled();
      expect(result).toEqual({ error: readBlocked.fichaMedico.message });
    });
  });
});
