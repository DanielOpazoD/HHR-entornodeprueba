import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyConfirmedRayenImport,
  RayenStructuralPlanChangedError,
} from '@/features/rayen-import/workflow/confirmRayenImport';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { ApplyResult } from '@/features/rayen-import/domain/applyCensusImportDiff';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  historicalRecord,
  motherAndNewbornDiff,
  repository,
} from './previousDayAdmissionCorrections.fixtures';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
const record = (lastUpdated: string): DailyRecord =>
  ({
    date: '2026-07-16',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated,
  }) as DailyRecord;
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
const createApplyResult = (resultRecord: DailyRecord): ApplyResult => ({
  record: resultRecord,
  applied: { admissions: 0, updates: 0, moves: 0, discharges: 0 },
  skipped: [],
});
describe('applyConfirmedRayenImport', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-26T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('finalizes a carried occupant even when the historical movement already exists', async () => {
    const base = record('confirmed');
    const applied = createApplyResult(base);
    const finalized = { ...applied, record: record('cleared') };
    const finalizeHistoricalDischarges = vi.fn().mockResolvedValue(finalized);
    const result = await applyConfirmedRayenImport({
      applyPreviousDays: false,
      base,
      diff: structuralDiff(),
      dailyRecord: {} as DailyRecordRepositoryPort,
      isAdmin: true,
      ensureRun: vi.fn(),
      applyDiff: vi.fn().mockResolvedValue(applied),
      getFreshRecord: vi.fn(),
      replanDiff: vi.fn(),
      createId: () => 'id',
      finalizeHistoricalDischarges,
    });
    expect(finalizeHistoricalDischarges).toHaveBeenCalledWith(applied);
    expect(result.record.lastUpdated).toBe('cleared');
  });

  it('keeps the committed day but stops historical cleanup if the session changed during confirmation', async () => {
    const base = record('confirmed');
    const applied = createApplyResult(base);
    const finalizeHistoricalDischarges = vi.fn().mockResolvedValue(applied);
    await expect(
      applyConfirmedRayenImport({
        applyPreviousDays: false,
        base,
        diff: structuralDiff(),
        dailyRecord: {} as DailyRecordRepositoryPort,
        isAdmin: true,
        ensureRun: vi.fn(),
        applyDiff: async () => {
          setSessionGeneration('another-session');
          setSessionGeneration(null);
          return applied;
        },
        getFreshRecord: vi.fn(),
        replanDiff: vi.fn(),
        createId: () => 'id',
        finalizeHistoricalDischarges,
      })
    ).rejects.toMatchObject({ committedResult: { record: base } });
    expect(finalizeHistoricalDischarges).not.toHaveBeenCalled();
  });

  it('does not replay a discharge captured before a new stay decision on that bed', async () => {
    const base = record('stale');
    const fresh = record('fresh');
    const patient = { ...createEmptyPatient('R1'), clinicalEpisodeId: 'one', patientName: 'Demo' };
    base.beds.R1 = patient;
    fresh.beds.R1 = {
      ...patient,
      dischargeReview: {
        episode: 'one',
        answer: 'hospitalized',
        day: fresh.date,
        at: fresh.date + 'T14:00:00Z',
        by: 'Demo',
        actorId: 'A',
        evidence: 'missing',
        runId: 'sync',
      },
    };
    const applyDiff = vi.fn().mockRejectedValue(new ConcurrencyError('Cambió el censo'));
    const replanDiff = vi.fn();
    const diff = structuralDiff({
      discharges: [{ bedId: 'R1', encounterId: 'one' } as CensusImportDiff['discharges'][number]],
    });
    await expect(
      applyConfirmedRayenImport({
        applyPreviousDays: false,
        base,
        diff,
        dailyRecord: {} as DailyRecordRepositoryPort,
        isAdmin: false,
        ensureRun: vi.fn(),
        applyDiff,
        getFreshRecord: async () => fresh,
        replanDiff,
        createId: () => 'id',
      })
    ).rejects.toThrow(/equipo confirmó/);
    expect(applyDiff).toHaveBeenCalledTimes(1);
    expect(replanDiff).not.toHaveBeenCalled();
  });
  it('retries a named concurrency conflict with a record freshly loaded into the query path', async () => {
    const stale = record('stale');
    const fresh = record('fresh');
    const initialDiff = {} as CensusImportDiff;
    const replannedDiff = { unchangedCount: 1 } as CensusImportDiff;
    const expected = createApplyResult(fresh);
    const conflict = new Error('Remote is newer');
    conflict.name = 'ConcurrencyError';
    const applyDiff = vi.fn().mockRejectedValueOnce(conflict).mockResolvedValueOnce(expected);
    const getFreshRecord = vi.fn().mockResolvedValue(fresh);
    const replanDiff = vi.fn().mockResolvedValue(replannedDiff);
    const onRetry = vi.fn();

    const result = await applyConfirmedRayenImport({
      applyPreviousDays: false,
      base: stale,
      diff: initialDiff,
      dailyRecord: {} as DailyRecordRepositoryPort,
      isAdmin: false,
      ensureRun: vi.fn(),
      applyDiff,
      getFreshRecord,
      replanDiff,
      createId: () => 'id',
      onRetry,
    });

    expect(result).toEqual({
      ...expected,
      appliedDiff: replannedDiff,
      historicalCorrectionsPending: false,
    });
    expect(getFreshRecord).toHaveBeenCalledTimes(1);
    expect(replanDiff).toHaveBeenCalledWith(fresh);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(applyDiff).toHaveBeenNthCalledWith(1, stale, initialDiff, undefined);
    expect(applyDiff).toHaveBeenNthCalledWith(2, fresh, replannedDiff, undefined);
  });

  it('rebases twice when the census changes again during confirmation', async () => {
    const stale = record('stale');
    const fresh1 = record('fresh-1');
    const fresh2 = record('fresh-2');
    const initialDiff = {} as CensusImportDiff;
    const replannedDiff1 = { unchangedCount: 1 } as CensusImportDiff;
    const replannedDiff2 = { unchangedCount: 2 } as CensusImportDiff;
    const expected = createApplyResult(fresh2);
    const conflict = new Error('El censo se actualizó hace un momento.');
    conflict.name = 'ConcurrencyError';
    const applyDiff = vi
      .fn()
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce(expected);
    const getFreshRecord = vi.fn().mockResolvedValueOnce(fresh1).mockResolvedValueOnce(fresh2);
    const replanDiff = vi
      .fn()
      .mockResolvedValueOnce(replannedDiff1)
      .mockResolvedValueOnce(replannedDiff2);

    const result = await applyConfirmedRayenImport({
      applyPreviousDays: false,
      base: stale,
      diff: initialDiff,
      dailyRecord: {} as DailyRecordRepositoryPort,
      isAdmin: false,
      ensureRun: vi.fn(),
      applyDiff,
      getFreshRecord,
      replanDiff,
      createId: () => 'id',
    });

    expect(result).toEqual({
      ...expected,
      appliedDiff: replannedDiff2,
      historicalCorrectionsPending: false,
    });

    expect(getFreshRecord).toHaveBeenCalledTimes(2);
    expect(replanDiff).toHaveBeenNthCalledWith(1, fresh1);
    expect(replanDiff).toHaveBeenNthCalledWith(2, fresh2);
    expect(applyDiff).toHaveBeenNthCalledWith(2, fresh1, replannedDiff1, undefined);
    expect(applyDiff).toHaveBeenNthCalledWith(3, fresh2, replannedDiff2, undefined);
  });

  it('stops after bounded retries when concurrent writes continue', async () => {
    const conflict = new Error('Remote is newer');
    conflict.name = 'ConcurrencyError';
    const applyDiff = vi.fn().mockRejectedValue(conflict);
    const getFreshRecord = vi
      .fn()
      .mockResolvedValueOnce(record('fresh-1'))
      .mockResolvedValueOnce(record('fresh-2'));
    const replanDiff = vi.fn().mockResolvedValue({} as CensusImportDiff);

    const rejection = await applyConfirmedRayenImport({
      applyPreviousDays: false,
      base: record('stale'),
      diff: {} as CensusImportDiff,
      dailyRecord: {} as DailyRecordRepositoryPort,
      isAdmin: false,
      ensureRun: vi.fn(),
      applyDiff,
      getFreshRecord,
      replanDiff,
      createId: () => 'id',
    }).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(ConcurrencyError);
    expect(rejection).toMatchObject({
      name: 'ConcurrencyError',
      message: expect.stringMatching(
        /HHR recargó y recalculó la propuesta, y la dejó sin guardar/i
      ),
      cause: conflict,
    });

    expect(applyDiff).toHaveBeenCalledTimes(3);
    expect(getFreshRecord).toHaveBeenCalledTimes(2);
    expect(replanDiff).toHaveBeenCalledTimes(2);
  });

  it('retries an accepted previous-day correction after a concurrent revision', async () => {
    const conflict = new Error('El registro ha sido modificado por otro usuario.');
    conflict.name = 'ConcurrencyError';
    vi.mocked(repository.updatePartial)
      .mockResolvedValueOnce({
        date: '2026-07-25',
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        concurrencyConflict: true,
        blockingError: conflict,
      } as never)
      .mockResolvedValueOnce({} as never);
    const acceptedDiff = {
      ...motherAndNewbornDiff,
      previousDayEdits: [
        {
          day: '2026-07-25',
          reason: 'admission-night-shift-correction',
          patientNames: ['Miduc Enudovur Mopef Tinu Genavi', 'RN de Miduc Tinu Genavi'],
          recordExists: true,
          withinEditingWindow: true,
          isSigned: false,
          admissionSubjects: [
            { kind: 'principal', bedId: 'H4C1', clinicalEpisodeId: '143100' },
            { kind: 'clinical-crib', bedId: 'H4C1', clinicalEpisodeId: '143101' },
          ],
        },
      ],
    } as CensusImportDiff;
    const expected = createApplyResult(historicalRecord);
    const applyDiff = vi.fn().mockResolvedValue(expected);
    const replanDiff = vi.fn();
    const onRetry = vi.fn();
    const finalizeHistoricalDischarges = vi.fn(async (applied: ApplyResult) => {
      expect(repository.updatePartial).toHaveBeenCalledTimes(2);
      return applied;
    });

    const result = await applyConfirmedRayenImport({
      applyPreviousDays: true,
      base: { ...historicalRecord, date: '2026-07-26' },
      diff: acceptedDiff,
      dailyRecord: repository,
      isAdmin: true,
      ensureRun: () => ({
        id: 'sync-run',
        startedAt: '2026-07-26T10:00:00.000Z',
        by: 'Enfermera prueba',
        sourceDate: '2026-07-26',
      }),
      applyDiff,
      finalizeHistoricalDischarges,
      getFreshRecord: vi.fn(),
      replanDiff,
      createId: () => 'movement-id',
      onRetry,
    });

    expect(result).toEqual({
      ...expected,
      appliedDiff: acceptedDiff,
      historicalCorrectionsPending: false,
    });

    expect(repository.updatePartial).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(applyDiff).toHaveBeenCalledTimes(1);
    expect(replanDiff).not.toHaveBeenCalled();
    expect(finalizeHistoricalDischarges).toHaveBeenCalledOnce();
  });

  it('preserves the confirmed selected day when historical corrections exhaust retries', async () => {
    const conflict = new Error('El registro ha sido modificado por otro usuario.');
    conflict.name = 'ConcurrencyError';
    vi.mocked(repository.updatePartial)
      .mockReset()
      .mockResolvedValue({
        date: '2026-07-25',
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        concurrencyConflict: true,
        blockingError: conflict,
      } as never);
    const acceptedDiff = {
      ...motherAndNewbornDiff,
      previousDayEdits: [
        {
          day: '2026-07-25',
          reason: 'admission-night-shift-correction',
          patientNames: ['Miduc Enudovur Mopef Tinu Genavi'],
          recordExists: true,
          withinEditingWindow: true,
          isSigned: false,
          admissionSubjects: [{ kind: 'principal', bedId: 'H4C1', clinicalEpisodeId: '143100' }],
        },
      ],
    } as CensusImportDiff;
    const expected = createApplyResult(historicalRecord);

    const caught = await applyConfirmedRayenImport({
      applyPreviousDays: true,
      base: { ...historicalRecord, date: '2026-07-26' },
      diff: acceptedDiff,
      dailyRecord: repository,
      isAdmin: true,
      ensureRun: () => ({
        id: 'sync-run',
        startedAt: '2026-07-26T10:00:00.000Z',
        by: 'Enfermera prueba',
        sourceDate: '2026-07-26',
      }),
      applyDiff: vi.fn().mockResolvedValue(expected),
      getFreshRecord: vi.fn(),
      replanDiff: vi.fn(),
      createId: () => 'movement-id',
    }).catch(error => error as unknown);

    expect(caught).toMatchObject({
      name: 'RayenHistoricalCorrectionAfterCommitError',
      committedResult: {
        ...expected,
        appliedDiff: acceptedDiff,
        historicalCorrectionsPending: false,
      },
    });
    expect(repository.updatePartial).toHaveBeenCalledTimes(3);
  });

  it('reports a non-durable historical validation failure without losing the selected-day commit', async () => {
    const historicalFailure = new Error('El día histórico quedó firmado durante la corrección.');
    vi.mocked(repository.updatePartial)
      .mockReset()
      .mockResolvedValue({
        date: '2026-07-25',
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        blockingError: historicalFailure,
      } as never);
    const acceptedDiff = {
      ...motherAndNewbornDiff,
      previousDayEdits: [
        {
          day: '2026-07-25',
          reason: 'admission-night-shift-correction',
          patientNames: ['Miduc Enudovur Mopef Tinu Genavi'],
          recordExists: true,
          withinEditingWindow: true,
          isSigned: false,
          admissionSubjects: [{ kind: 'principal', bedId: 'H4C1', clinicalEpisodeId: '143100' }],
        },
      ],
    } as CensusImportDiff;
    const expected = createApplyResult(historicalRecord);

    const caught = await applyConfirmedRayenImport({
      applyPreviousDays: true,
      base: { ...historicalRecord, date: '2026-07-26' },
      diff: acceptedDiff,
      dailyRecord: repository,
      isAdmin: true,
      ensureRun: () => ({
        id: 'sync-run',
        startedAt: '2026-07-26T10:00:00.000Z',
        by: 'Enfermera prueba',
        sourceDate: '2026-07-26',
      }),
      applyDiff: vi.fn().mockResolvedValue(expected),
      getFreshRecord: vi.fn(),
      replanDiff: vi.fn(),
      createId: () => 'movement-id',
    }).catch(error => error as unknown);

    expect(caught).toMatchObject({
      name: 'RayenHistoricalCorrectionAfterCommitError',
      committedResult: {
        ...expected,
        appliedDiff: acceptedDiff,
        historicalCorrectionsPending: false,
      },
    });
    expect(repository.updatePartial).toHaveBeenCalledOnce();
  });

  it('marks a historical correction pending only after its exact outbox write is durable', async () => {
    vi.mocked(repository.updatePartial)
      .mockReset()
      .mockResolvedValue({
        savedHere: true,
        state: 'not_saved',
        reason: 'blocked',
      } as never);
    const acceptedDiff = {
      ...motherAndNewbornDiff,
      previousDayEdits: [
        {
          day: '2026-07-25',
          reason: 'admission-night-shift-correction',
          patientNames: ['Miduc Enudovur Mopef Tinu Genavi'],
          recordExists: true,
          withinEditingWindow: true,
          isSigned: false,
          admissionSubjects: [{ kind: 'principal', bedId: 'H4C1', clinicalEpisodeId: '143100' }],
        },
      ],
    } as CensusImportDiff;
    const expected = createApplyResult(historicalRecord);

    const finalizeHistoricalDischarges = vi.fn();
    const result = await applyConfirmedRayenImport({
      finalizeHistoricalDischarges,
      applyPreviousDays: true,
      base: { ...historicalRecord, date: '2026-07-26' },
      diff: acceptedDiff,
      dailyRecord: repository,
      isAdmin: true,
      ensureRun: () => ({
        id: 'sync-run',
        startedAt: '2026-07-26T10:00:00.000Z',
        by: 'Enfermera prueba',
        sourceDate: '2026-07-26',
      }),
      applyDiff: vi.fn().mockResolvedValue(expected),
      getFreshRecord: vi.fn(),
      replanDiff: vi.fn(),
      createId: () => 'movement-id',
    });

    expect(result).toMatchObject({
      record: expected.record,
      appliedDiff: acceptedDiff,
      historicalCorrectionsPending: true,
    });
    expect(repository.updatePartial).toHaveBeenCalledOnce();
    expect(finalizeHistoricalDischarges).not.toHaveBeenCalled();
  });

  it('returns a materially changed replan to review before applying historical corrections', async () => {
    const conflict = new Error('Remote is newer');
    conflict.name = 'ConcurrencyError';
    const initialDiff = { ...motherAndNewbornDiff, previousDayEdits: [] } as CensusImportDiff;
    const replannedDiff = {
      ...motherAndNewbornDiff,
      previousDayEdits: [
        {
          day: '2026-07-25',
          reason: 'admission-night-shift-correction',
          patientNames: ['Miduc Enudovur Mopef Tinu Genavi', 'RN de Miduc Tinu Genavi'],
          recordExists: true,
          withinEditingWindow: true,
          isSigned: false,
          admissionSubjects: [
            { kind: 'principal', bedId: 'H4C1', clinicalEpisodeId: '143100' },
            { kind: 'clinical-crib', bedId: 'H4C1', clinicalEpisodeId: '143101' },
          ],
        },
      ],
    } as CensusImportDiff;
    const stale = { ...historicalRecord, date: '2026-07-26', lastUpdated: 'stale' };
    const fresh = { ...stale, lastUpdated: 'fresh' };
    const applyDiff = vi.fn().mockRejectedValueOnce(conflict);
    vi.mocked(repository.updatePartial)
      .mockReset()
      .mockResolvedValue({} as never);

    const caught = await applyConfirmedRayenImport({
      applyPreviousDays: true,
      base: stale,
      diff: initialDiff,
      dailyRecord: repository,
      isAdmin: true,
      ensureRun: () => ({
        id: 'sync-run',
        startedAt: '2026-07-26T10:00:00.000Z',
        by: 'Enfermera prueba',
        sourceDate: '2026-07-26',
      }),
      applyDiff,
      getFreshRecord: vi.fn().mockResolvedValue(fresh),
      replanDiff: vi.fn().mockResolvedValue(replannedDiff),
      clinicalDay: '2026-07-26',
      createId: () => 'movement-id',
    }).catch(error => error as unknown);

    expect(caught).toBeInstanceOf(RayenStructuralPlanChangedError);
    expect(caught).toMatchObject({
      name: 'RayenStructuralPlanChangedError',
      freshRecord: fresh,
      replannedDiff,
    });

    expect(applyDiff).toHaveBeenCalledOnce();
    expect(repository.updatePartial).not.toHaveBeenCalled();
  });
});
