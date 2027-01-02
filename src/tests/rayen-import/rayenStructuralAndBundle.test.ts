import '~/eloisa-extension/contratos/clinical-read-error-contract.js';
import '~/eloisa-extension/censo/capture-read-recovery.js';
import '~/eloisa-extension/censo/census-sync-horizon-runtime.js';
import '~/eloisa-extension/clinico/clinical-day-runtime.js';
import '~/eloisa-extension/fichamedico/fichamedico-read-resilience.js';
import '~/eloisa-extension/censo/rayen-sync-bundle-runtime.js';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import {
  areRayenStructuralPlansEquivalent,
  RayenHistoricalCorrectionAfterCommitError,
} from '@/features/rayen-import/workflow/confirmRayenImport';
import { hasUnchangedRayenStructuralState } from '@/features/rayen-import/workflow/rayenCensusDiffApplication';
import { runRayenStructuralPersistenceLifecycle } from '@/features/rayen-import/workflow/rayenSnapshotPersistenceExecution';
import {
  canSyncWithoutMovementConfirmation,
  resolveRayenSnapshotPlanningStage,
} from '@/features/rayen-import/workflow/rayenSnapshotPreview';
import {
  executeRayenStructuralPersistence,
  summarizeRayenStructuralCommit,
} from '@/features/rayen-import/workflow/rayenStructuralCommitOutcome';
import {
  consumeRayenStructuralReviewTiming,
  startRayenStructuralReviewTiming,
  type RayenStructuralReplan,
} from '@/features/rayen-import/workflow/rayenStructuralConvergence';
import {
  buildRayenStructuralPersistenceBase,
  stableStringify,
} from '@/features/rayen-import/workflow/rayenStructuralPersistenceBase';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { afterEach, describe, expect, it, vi } from 'vitest';

const createStructuralDiff = (overrides: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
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

const READY_BUNDLE_HEALTH = {
  fichaMedico: { status: 'ready', message: 'Ficha Médico disponible.' },
  gestionCamas: { status: 'ready', message: 'Gestión de Camas disponible.' },
};

const EMPTY_BUNDLE_SNAPSHOT = {
  snapshot: {
    capturedAt: '2026-07-24T10:00:00.000Z',
    facilityId: 1342,
    encounters: [],
    isComplete: true,
  },
};

describe('rayenSnapshotPersistenceExecution', () => {
  const diff = createStructuralDiff({
    unchangedCount: 1,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 1,
    },
  });

  const committedResult = {
    appliedDiff: diff,
    skipped: [],
    historicalCorrectionsPending: false,
    confirmedHandoff: { source: 'snapshot' },
  };

  const createInput = ({
    activeExecutionKeys = new Set<string>(),
    isCurrent = vi.fn().mockReturnValue(true),
    persist = vi.fn().mockResolvedValue(committedResult),
    continueAfterCommit = vi.fn().mockResolvedValue(undefined),
  } = {}) => ({
    executionKey: 'run-1:request-1:2026-08-25',
    activeExecutionKeys,
    isCurrent,
    startPersistence: vi.fn(),
    persist: persist as never,
    continueAfterCommit,
    finishFailedPersistence: vi.fn(),
  });

  describe('runRayenStructuralPersistenceLifecycle', () => {
    it('owns one applied persistence lifecycle and releases its execution key', async () => {
      const input = createInput({ activeExecutionKeys: new Set(['newer-run']) });

      const result = await runRayenStructuralPersistenceLifecycle(input);

      expect(result).toMatchObject({ kind: 'committed', outcome: { kind: 'applied' } });
      expect(input.startPersistence).toHaveBeenCalledOnce();
      expect(input.persist).toHaveBeenCalledOnce();
      expect(input.continueAfterCommit).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'applied' })
      );
      expect(input.finishFailedPersistence).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set(['newer-run']));
    });

    it('does not start a stale or duplicate execution', async () => {
      const stale = createInput({ isCurrent: vi.fn().mockReturnValue(false) });
      const activeExecutionKeys = new Set(['run-1:request-1:2026-08-25']);
      const duplicate = createInput({ activeExecutionKeys });

      await expect(runRayenStructuralPersistenceLifecycle(stale)).resolves.toEqual({
        kind: 'not_started',
      });
      await expect(runRayenStructuralPersistenceLifecycle(duplicate)).resolves.toEqual({
        kind: 'not_started',
      });

      expect(stale.startPersistence).not.toHaveBeenCalled();
      expect(stale.persist).not.toHaveBeenCalled();
      expect(duplicate.startPersistence).not.toHaveBeenCalled();
      expect(duplicate.persist).not.toHaveBeenCalled();
      expect(activeExecutionKeys).toEqual(new Set(['run-1:request-1:2026-08-25']));
    });

    it('reports an uncommitted persistence failure without clinical continuation', async () => {
      const error = new Error('write failed');
      const input = createInput({ persist: vi.fn().mockRejectedValue(error) });

      await expect(runRayenStructuralPersistenceLifecycle(input)).resolves.toEqual({
        kind: 'failed',
      });

      expect(input.finishFailedPersistence).toHaveBeenCalledWith(error);
      expect(input.continueAfterCommit).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set());
    });

    it('routes a normal post-commit clinical failure through the failure handler', async () => {
      const error = new Error('clinical failed');
      const input = createInput({
        continueAfterCommit: vi.fn().mockRejectedValue(error),
      });

      await expect(runRayenStructuralPersistenceLifecycle(input)).resolves.toEqual({
        kind: 'failed',
      });

      expect(input.finishFailedPersistence).toHaveBeenCalledWith(error);
      expect(input.activeExecutionKeys).toEqual(new Set());
    });

    it('preserves fresh-capture propagation after an already committed correction', async () => {
      const correctionError = new RayenHistoricalCorrectionAfterCommitError(
        committedResult as never,
        new Error('historical conflict')
      );
      const clinicalError = new Error('clinical failed after correction');
      const input = createInput({
        persist: vi.fn().mockRejectedValue(correctionError),
        continueAfterCommit: vi.fn().mockRejectedValue(clinicalError),
      });

      await expect(runRayenStructuralPersistenceLifecycle(input)).rejects.toBe(clinicalError);

      expect(input.continueAfterCommit).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'requires_fresh_capture' })
      );
      expect(input.finishFailedPersistence).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set());
    });

    it('silently releases ownership when persistence belongs to a superseded execution', async () => {
      const input = createInput({ persist: vi.fn().mockResolvedValue(null) });

      await expect(runRayenStructuralPersistenceLifecycle(input)).resolves.toEqual({
        kind: 'not_started',
      });

      expect(input.continueAfterCommit).not.toHaveBeenCalled();
      expect(input.finishFailedPersistence).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set());
    });

    it('releases ownership when a route-specific precondition declines to start', async () => {
      const input = createInput();
      input.startPersistence.mockReturnValue(false);

      await expect(runRayenStructuralPersistenceLifecycle(input)).resolves.toEqual({
        kind: 'not_started',
      });

      expect(input.persist).not.toHaveBeenCalled();
      expect(input.continueAfterCommit).not.toHaveBeenCalled();
      expect(input.activeExecutionKeys).toEqual(new Set());
    });
  });
});

describe('rayenSnapshotPreviewDecision', () => {
  const createDiff = (conflictCount = 0): CensusImportDiff =>
    createStructuralDiff({
      conflicts:
        conflictCount > 0 ? [{ bedId: 'H1C1', reason: 'La ubicación requiere revisión.' }] : [],
      unchangedCount: 1,
      summary: {
        admissions: 0,
        updates: 0,
        moves: 0,
        discharges: 0,
        pendingAdministrativeDischarges: 0,
        conflicts: conflictCount,
        unchanged: 1,
      },
    });

  describe('canSyncWithoutMovementConfirmation', () => {
    it('persists a true no-change result without opening a review', () => {
      expect(canSyncWithoutMovementConfirmation(createDiff())).toBe(true);
    });

    it('preserves conflict-only no-change persistence while the conflict remains reviewable', () => {
      expect(canSyncWithoutMovementConfirmation(createDiff(1))).toBe(true);
      expect(resolveRayenSnapshotPlanningStage(true, true)).toEqual({ type: 'syncing_clinical' });
    });

    it('does not classify pending previous-day corrections as a no-change plan', () => {
      const diff = {
        ...createDiff(),
        previousDayEdits: [
          {
            day: '2026-07-15',
            reason: 'discharge-day-correction',
            patientNames: ['Paciente prueba'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      } as CensusImportDiff;

      expect(canSyncWithoutMovementConfirmation(diff)).toBe(false);
    });

    it('keeps an unapplied structural conflict cancellable before confirmation', () => {
      expect(resolveRayenSnapshotPlanningStage(false, true)).toEqual({
        type: 'needs_review',
        scope: 'structure',
      });
    });

    it('awaits confirmation for an ordinary structural plan', () => {
      expect(resolveRayenSnapshotPlanningStage(false, false)).toEqual({
        type: 'awaiting_review',
      });
    });
  });
});

describe('rayenStableStringify', () => {
  describe('stableStringify (Rayen structural comparisons)', () => {
    it('ignores key order and omits undefined object entries', () => {
      expect(stableStringify({ b: 1, a: { d: undefined, c: 'x' } })).toBe('{"a":{"c":"x"},"b":1}');
      expect(stableStringify({ a: 1, b: undefined })).toBe(stableStringify({ a: 1 }));
    });

    it('keeps array order and writes undefined values as null', () => {
      expect(stableStringify([2, undefined, null, 1])).toBe('[2,null,null,1]');
      expect(stableStringify(undefined)).toBe('null');
      expect(stableStringify([1, 2])).not.toBe(stableStringify([2, 1]));
    });

    it('escapes keys and strings like JSON', () => {
      expect(stableStringify({ 'a"b': 'c\n' })).toBe('{"a\\"b":"c\\n"}');
    });
  });
});

describe('rayenStructuralCheckpoint', () => {
  const record = (): DailyRecord =>
    ({
      date: '2026-08-27',
      beds: {},
      activeExtraBeds: [],
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-08-27T10:00:00.000Z',
    }) as DailyRecord;

  describe('hasUnchangedRayenStructuralState', () => {
    it('ignores audit timestamps and Rayen history metadata', () => {
      const before = record();
      const after = {
        ...before,
        lastUpdated: '2026-08-27T10:01:00.000Z',
        rayenSync: {
          at: '2026-08-27T10:01:00.000Z',
          by: 'Operador HHR',
          runId: 'run-1',
          status: 'applied',
        },
      } as DailyRecord;

      expect(hasUnchangedRayenStructuralState(before, after)).toBe(true);
    });

    it('compares nested clinical data and detects pending edits even with missing optional fields', () => {
      const before = record();
      before.beds.R1 = {
        ...createEmptyPatient('R1'),
        patientName: 'Demo',
        clinicalEpisodeId: 'one',
        devices: ['CVC'],
      };
      const after = structuredClone(before);
      delete before.beds.R1.birthDate;
      after.beds.R1 = { ...after.beds.R1!, birthDate: undefined };
      expect(hasUnchangedRayenStructuralState(before, after)).toBe(true);
      after.beds.R1.devices = ['CVC', 'CUP'];
      expect(hasUnchangedRayenStructuralState(before, after)).toBe(false);
    });

    it('rejects a metadata checkpoint when an occupancy-only bed changes availability', () => {
      const before = record();
      const after = { ...before, activeExtraBeds: ['BOX 1 UEA'] } as DailyRecord;

      expect(hasUnchangedRayenStructuralState(before, after)).toBe(false);
    });

    it('rejects a metadata checkpoint when a movement collection changes', () => {
      const before = record();
      const after = {
        ...before,
        discharges: [{ id: 'movement-1' }],
      } as DailyRecord;

      expect(hasUnchangedRayenStructuralState(before, after)).toBe(false);
    });
  });
});

describe('rayenStructuralCommitOutcome', () => {
  const emptyDiff = createStructuralDiff({
    unchangedCount: 1,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 1,
    },
  });

  const committedResult = (skipped: unknown[] = []) =>
    ({
      appliedDiff: emptyDiff,
      skipped,
      historicalCorrectionsPending: false,
      confirmedHandoff: {},
    }) as never;

  describe('summarizeRayenStructuralCommit', () => {
    it('keeps unapplied previous-day edits visible as skipped work', () => {
      const appliedDiff = {
        ...emptyDiff,
        previousDayEdits: [
          {
            day: '2026-07-27',
            reason: 'discharge-day-correction',
            patientNames: ['Paciente prueba'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      } as CensusImportDiff;

      const summary = summarizeRayenStructuralCommit(
        {
          appliedDiff,
          skipped: [],
          historicalCorrectionsPending: false,
          confirmedHandoff: {} as never,
        } as never,
        false
      );

      expect(summary.skippedItems).toBe(1);
      expect(summary.hasSkippedItems).toBe(true);
    });

    it('counts overlapping historical follow-up signals only once', () => {
      const appliedDiff = {
        ...emptyDiff,
        previousDayEdits: [
          {
            day: '2026-07-27',
            reason: 'discharge-day-correction',
            patientNames: ['Paciente prueba'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      } as CensusImportDiff;

      const summary = summarizeRayenStructuralCommit(
        {
          appliedDiff,
          skipped: [],
          historicalCorrectionsPending: true,
          confirmedHandoff: {} as never,
        } as never,
        true
      );

      expect(summary.skippedItems).toBe(1);
      expect(summary.hasSkippedItems).toBe(true);
    });
  });

  describe('executeRayenStructuralPersistence', () => {
    it('reports one deterministic aggregate duration without changing the outcome', async () => {
      const result = committedResult();
      const now = vi.fn().mockReturnValueOnce(1_000).mockReturnValueOnce(1_275);
      const onDuration = vi.fn();

      await expect(
        executeRayenStructuralPersistence(async () => result, { now, onDuration })
      ).resolves.toMatchObject({ kind: 'applied', result });

      expect(onDuration).toHaveBeenCalledOnce();
      expect(onDuration).toHaveBeenCalledWith(275);
    });

    it('keeps persistence classification authoritative if telemetry reporting fails', async () => {
      const result = committedResult();

      await expect(
        executeRayenStructuralPersistence(async () => result, {
          onDuration: () => {
            throw new Error('telemetry failed');
          },
        })
      ).resolves.toMatchObject({ kind: 'applied', result });
    });

    it('classifies a complete structural write as applied', async () => {
      const result = committedResult();

      await expect(executeRayenStructuralPersistence(async () => result)).resolves.toMatchObject({
        kind: 'applied',
        result,
        commit: { hasSkippedItems: false },
      });
    });

    it('classifies skipped structural work as applied with omissions', async () => {
      const result = committedResult([{ kind: 'admission', bedId: 'R1', reason: 'occupied' }]);

      await expect(executeRayenStructuralPersistence(async () => result)).resolves.toMatchObject({
        kind: 'applied_with_omissions',
        result,
        commit: { hasSkippedItems: true, skippedItems: 1 },
      });
    });

    it('does not report applicable previous-day work as omitted when confirmation includes it', async () => {
      const appliedDiff = {
        ...emptyDiff,
        previousDayEdits: [
          {
            day: '2026-07-27',
            reason: 'discharge-day-correction',
            patientNames: ['Paciente prueba'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
          },
        ],
      } as CensusImportDiff;
      const result = {
        appliedDiff,
        skipped: [],
        historicalCorrectionsPending: false,
        confirmedHandoff: {},
      } as never;

      await expect(
        executeRayenStructuralPersistence(async () => result, { applyPreviousDays: true })
      ).resolves.toMatchObject({
        kind: 'applied',
        commit: { hasSkippedItems: false, skippedItems: 0 },
      });
    });

    it('preserves a committed write that requires a fresh capture', async () => {
      const result = committedResult();
      const error = new RayenHistoricalCorrectionAfterCommitError(result, new Error('conflict'));

      await expect(
        executeRayenStructuralPersistence(async () => {
          throw error;
        })
      ).resolves.toMatchObject({
        kind: 'requires_fresh_capture',
        result,
        error,
        commit: { hasSkippedItems: true, skippedItems: 1 },
      });
    });

    it('returns an uncommitted persistence error as failed', async () => {
      const error = new Error('write failed');

      await expect(
        executeRayenStructuralPersistence(async () => {
          throw error;
        })
      ).resolves.toEqual({ kind: 'failed', error });
    });

    it('keeps a superseded execution silent', async () => {
      const onDuration = vi.fn();

      await expect(
        executeRayenStructuralPersistence(async () => null, { onDuration })
      ).resolves.toBeNull();

      expect(onDuration).not.toHaveBeenCalled();
    });
  });
});

describe('rayenStructuralConvergence', () => {
  const plan = {
    runId: 'run-1',
    requestId: 'request-1',
    selectedDate: '2026-08-25',
    clinicalDay: '2026-08-25',
    replan: async () => ({}) as never,
  } satisfies RayenStructuralReplan;

  describe('Rayen structural review timing', () => {
    it('consumes each human review interval once and can restart after replanning', () => {
      const first = startRayenStructuralReviewTiming(plan, () => 1_000);
      const consumedFirst = consumeRayenStructuralReviewTiming(first, () => 1_650);

      expect(consumedFirst.durationMs).toBe(650);
      expect(consumedFirst.plan).not.toHaveProperty('reviewStartedAtMs');
      expect(
        consumeRayenStructuralReviewTiming(consumedFirst.plan, () => 2_000).durationMs
      ).toBeNull();

      const replanned = startRayenStructuralReviewTiming(consumedFirst.plan, () => 2_100);
      expect(consumeRayenStructuralReviewTiming(replanned, () => 2_400).durationMs).toBe(300);
    });
  });
});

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
    buildRayenStructuralPersistenceBase(authoritative, pendingLocal, createStructuralDiff(), {
      localWriteState: 'active',
    });

  describe('buildRayenStructuralPersistenceBase on a split day', () => {
    it('fails closed when an active unconfirmed local write is still pending', () => {
      expect(() =>
        build(
          record({ R4: patient() }, `${date}T20:00:00.000Z`, {
            clinicalDerivedLayout: marker,
            meta: { revision: 9 },
          })
        )
      ).toThrow('Hay cambios locales sin confirmar. Actualiza el censo antes de continuar.');
    });

    it('uses the authoritative day with its split marker and meta when no local write is pending', () => {
      const authoritative = record({ R4: patient() }, `${date}T20:00:00.000Z`, {
        clinicalDerivedLayout: marker,
        meta: { revision: 9 },
      });
      const base = buildRayenStructuralPersistenceBase(
        authoritative,
        pendingLocal,
        createStructuralDiff()
      );

      expect(base).toBe(authoritative);
      expect(base.beds.R4).not.toHaveProperty('vitalSignsHistory');
      expect(base.beds.R4).not.toHaveProperty('clinicalSyncCheckpoint');
      expect(base).toMatchObject({ clinicalDerivedLayout: marker, meta: { revision: 9 } });
    });
  });
});

describe('rayenStructuralPlanEquivalence', () => {
  describe('reviewed structural plan equivalence', () => {
    it('ignores audit-only unchanged counters while preserving the reviewed operations', () => {
      expect(
        areRayenStructuralPlansEquivalent(
          createStructuralDiff({ unchangedCount: 1 }),
          createStructuralDiff({ unchangedCount: 9 })
        )
      ).toBe(true);
    });

    it('detects a newly introduced admission before a CAS retry', () => {
      expect(
        areRayenStructuralPlansEquivalent(
          createStructuralDiff(),
          createStructuralDiff({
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

  const captureWithHealthAfter = (after: Record<string, unknown>) => {
    const times = [new Date('2026-07-24T18:00:00.000Z'), new Date('2026-07-24T18:00:21.000Z')];
    return runtime.capture({
      dateStart: '2026-07-24',
      dateEnd: '2026-07-25',
      readHealth: vi.fn().mockResolvedValueOnce(READY_BUNDLE_HEALTH).mockResolvedValueOnce(after),
      readFichaScope: vi.fn().mockResolvedValue('1342:3:5'),
      readSnapshot: vi.fn().mockResolvedValue(EMPTY_BUNDLE_SNAPSHOT),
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
        ...READY_BUNDLE_HEALTH,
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
          ...READY_BUNDLE_HEALTH,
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

  const readBlocked: Health = {
    ...READY_BUNDLE_HEALTH,
    fichaMedico: {
      status: 'stale',
      message: globals.HhrFichaMedicoReadResilience.describeSessionStatus({
        sessionReady: true,
        readBlocked: true,
      }).message,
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
      const readSnapshot = vi.fn().mockResolvedValue(EMPTY_BUNDLE_SNAPSHOT);

      const result = await capture([readBlocked, READY_BUNDLE_HEALTH], readSnapshot);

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
        .mockResolvedValueOnce(EMPTY_BUNDLE_SNAPSHOT);

      const pending = capture(
        [READY_BUNDLE_HEALTH, readBlocked, READY_BUNDLE_HEALTH],
        readSnapshot
      );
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
      const readSnapshot = vi.fn().mockResolvedValue(EMPTY_BUNDLE_SNAPSHOT);

      const result = await capture(
        [
          {
            ...READY_BUNDLE_HEALTH,
            fichaMedico: { status: 'stale', message: 'La sesión de Ficha Médico venció.' },
          },
        ],
        readSnapshot
      );

      expect(readSnapshot).not.toHaveBeenCalled();
      expect(result).toEqual({ error: 'La sesión de Ficha Médico venció.' });
    });

    it('does not read when Gestión de Camas is also unavailable', async () => {
      const readSnapshot = vi.fn().mockResolvedValue(EMPTY_BUNDLE_SNAPSHOT);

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
