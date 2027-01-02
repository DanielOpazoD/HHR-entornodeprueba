// @vitest-environment jsdom
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { act, renderHook } from '@testing-library/react';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { EMPTY_PATIENT } from '@/constants/patient';
import {
  buildRecord,
  buildPatient,
} from '@/tests/services/repositories/dailyRecordRepositoryWriteServiceFixtures';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createMockDailyRecordRepositoryPort } from '@/tests/factories/dailyRecordPortMocks';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { PatientData } from '@/types/domain/patient';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { RayenSyncRun } from '@/features/rayen-import/workflow/rayenSyncHistory';
import { createRayenCensusDiffApplication } from '@/features/rayen-import/workflow/rayenCensusDiffApplication';
import { finalizeRayenHistoricalDischarges } from '@/features/rayen-import/workflow/finalizeRayenHistoricalDischarges';
import { applyConfirmedRayenImport } from '@/features/rayen-import/workflow/confirmRayenImport';
import { findPatientErasures } from '@/services/repositories/dailyRecordErasureGuard';
import { checkRegression } from '@/utils/integrityGuard';
import { evaluateDailyRecordClinicalAuthority } from '@/services/repositories/dailyRecordClinicalAuthorityPolicy';
import { computePreviousDayEdits } from '@/features/rayen-import/workflow/previousDayCorrections';
import { resolveHistoricalCudyrBatchOperation } from '@/features/rayen-import/domain/historicalCudyrPatch';
import { buildDischarge } from '@/features/rayen-import/domain/applyCensusImportDiff';

const makeConfirmedResult = (confirmedRecord: DailyRecord): DailyRecordWriteResult => ({
  date: confirmedRecord.date,
  savedHere: true,
  state: 'confirmed',
  localCopy: 'current',
  confirmedRecord,
});

const setup = async (emptyCrib = false) => {
  const date = '2026-09-27';
  const run: RayenSyncRun = {
    id: 'synthetic-historical-run',
    sourceDate: date,
    startedAt: '2026-09-28T03:00:00.000Z',
    by: 'Test',
  };
  const departed: PatientData = {
    ...buildPatient('R3', 'Paciente histórico sintético'),
    clinicalEpisodeId: 'episode-departed',
    location: 'HOSPITALIZACION',
    bedMode: 'Cuna',
    ...(emptyCrib ? { clinicalCrib: { ...EMPTY_PATIENT, bedId: 'R3-crib' } } : {}),
  };
  const active = {
    ...buildPatient('R2', 'Paciente activo sintético'),
    clinicalEpisodeId: 'episode-active',
  };
  let remote: DailyRecord = { ...buildRecord(date), beds: { R3: departed, R2: active } };
  const entry = {
    bedId: 'R3',
    rut: departed.rut,
    patientName: departed.patientName,
    encounterId: departed.clinicalEpisodeId,
    kind: 'alta' as const,
    status: 'Vivo' as const,
    reason: 'administrative-discharge' as const,
    correctedDay: '2026-09-26',
    correctedTime: '15:00',
  };
  const diff: CensusImportDiff = {
    admissions: [],
    updates: [],
    moves: [],
    discharges: [entry],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 1,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 1,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 1,
    },
  };
  const stamp = (record: DailyRecord) => ({
    record: {
      ...record,
      rayenSync: { at: run.startedAt, by: run.by, runId: run.id, status: 'applied' },
      rayenSyncHistory: [{ ...run, completedAt: run.startedAt, status: 'applied' }],
    } as DailyRecord,
  });
  const accept = (record: DailyRecord) => {
    expect(findPatientErasures(remote, record)).toEqual([]);
    expect(checkRegression(remote, record).isSuspicious).toBe(false);
    remote = { ...record, lastUpdated: '2026-09-28T03:01:00.000Z' };
    return {
      record: remote,
      result: makeConfirmedResult(remote),
    };
  };
  const save = vi.fn(async (record: DailyRecord) => accept(record));
  const checkpoint = vi.fn<DailyRecordRepositoryPort['updatePartial']>(
    async (_date, patch) => accept({ ...remote, ...patch }).result
  );
  const queryClient = new QueryClient();
  const hook = renderHook(() =>
    createRayenCensusDiffApplication({
      ensureRun: () => run,
      applyRunToRecord: stamp,
      saveDailyRecord: save,
      checkpointRepository: { updatePartial: checkpoint },
      queryClient,
      loadAuthoritativeRecord: async () => remote,
      loadLocalRecord: async () => ({
        record: remote,
        writeState: 'none' as const,
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
      }),
      recordRunPerformance: vi.fn(),
    })
  );
  let applied!: Awaited<ReturnType<typeof hook.result.current>>;
  await act(async () => {
    applied = await hook.result.current(remote, diff, undefined, guardAuthoringSession());
  });
  const history = buildRecord(entry.correctedDay);
  history.discharges = [
    buildDischarge(departed, entry, history, {
      idFactory: () => 'historical-movement',
      now: new Date(run.startedAt),
      syncRunId: run.id,
    }),
  ];
  const patch = vi.fn<DailyRecordRepositoryPort['updatePartial']>(
    async (targetDate, value, options) => {
      expect(options?.intentionalBedClear?.confirmedOccupant.clinicalEpisodeId).toBe(
        departed.clinicalEpisodeId
      );
      // The server decides first and returns the record it accepted; nothing is shown early.
      expect(Object.keys(options ?? {}).sort()).toEqual([
        'authoringSession',
        'baseRecord',
        'dailyRecordWriteLease',
        'intentionalBedClear',
        'requireConfirmedRecord',
        'requireRemoteAuthorityFirst',
      ]);
      expect(options).toMatchObject({
        requireConfirmedRecord: true,
        requireRemoteAuthorityFirst: true,
      });
      expect(Object.keys(value)).toEqual(['beds.R3']);
      const target = targetDate === history.date ? history : remote;
      const bedPatch = (value as Record<string, unknown>)['beds.R3'] as PatientData;
      expect(bedPatch).toMatchObject({
        bedMode: target.beds.R3.bedMode,
        location: target.beds.R3.location,
        patientName: '',
      });
      if (targetDate === history.date) {
        history.beds.R3 = bedPatch;
        history.lastUpdated = '2026-09-28T03:01:30.000Z';
        return makeConfirmedResult(history);
      }
      remote = {
        ...remote,
        beds: { ...remote.beds, R3: bedPatch },
        lastUpdated: '2026-09-28T03:02:00.000Z',
      };
      return makeConfirmedResult(remote);
    }
  );
  const repository = {
    getAuthoritativeForDate: vi.fn<DailyRecordRepositoryPort['getAuthoritativeForDate']>(
      async day => (day === date ? remote : history)
    ),
    updatePartial: patch,
  };
  return {
    applied,
    diff,
    repository,
    patch,
    queryClient,
    history,
    save,
    checkpoint,
    replaceRemote: (value: DailyRecord) => {
      remote = value;
    },
    current: () => remote,
  };
};

describe('historical discharge structural-to-clinical handoff', () => {
  it('keeps the historical occupant through the selected-day CAS, then clears only after its movement is confirmed', async () => {
    const x = await setup();
    expect(x.checkpoint).toHaveBeenCalledOnce();
    expect(x.save).not.toHaveBeenCalled();
    expect(x.applied.record.beds.R3.patientName).toBeTruthy();
    expect(x.applied.record.discharges).toEqual([]);
    expect(x.applied.confirmedHandoff.safeClinicalEpisodeIds).toEqual(['episode-active']);
    const finished = await finalizeRayenHistoricalDischarges(
      x.applied,
      x.repository,
      x.queryClient
    );
    expect(x.patch).toHaveBeenCalledOnce();
    expect(finished.record.beds.R3.patientName).toBe('');
    expect(finished.record.beds.R3).toMatchObject({ location: 'HOSPITALIZACION', bedMode: 'Cuna' });
    expect(finished.record.beds.R2.clinicalEpisodeId).toBe('episode-active');
    expect(finished.record.discharges).toEqual([]);
    expect(x.history.discharges).toHaveLength(1);
    expect(finished.confirmedHandoff.acceptedRevision).toBe(finished.record.lastUpdated);
    expect(finished.confirmedHandoff.safeClinicalEpisodeIds).toEqual(['episode-active']);
  });

  it.each([false, true])(
    'clears a copied empty crib form without inventing a newborn discharge (historical form: %s)',
    async historicalForm => {
      const x = await setup(true);
      x.history.beds.R3 = {
        ...x.applied.record.beds.R3,
        clinicalCrib: historicalForm ? { ...EMPTY_PATIENT, bedId: 'R3-crib' } : undefined,
      };
      const finished = await finalizeRayenHistoricalDischarges(
        x.applied,
        x.repository,
        x.queryClient,
        true
      );
      expect(x.repository.getAuthoritativeForDate.mock.calls.map(([day]) => day)).toEqual([
        x.history.date,
        x.applied.record.date,
      ]);
      expect(x.patch).toHaveBeenCalledTimes(2);
      expect(x.patch.mock.calls[1][2]).toMatchObject({
        intentionalBedClear: { confirmedAssociatedCrib: { presenceOnly: true } },
      });
      expect(finished.record.beds.R3.patientName).toBe('');
      expect(finished.record.beds.R3.clinicalCrib).toBeUndefined();
      expect(x.history.discharges).toHaveLength(1);
      expect(finished.record.discharges).toHaveLength(0);
    }
  );

  it.each(['patientName', 'rut', 'clinicalEpisodeId'] as const)(
    'preserves a real crib identified only by %s',
    async field => {
      const x = await setup(true);
      x.applied.record.beds.R3.clinicalCrib![field] = 'synthetic-identity';
      await expect(
        finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient, true)
      ).rejects.toThrow('cuna asociada');
      expect(x.patch).not.toHaveBeenCalled();
    }
  );

  it.each(['transfers', 'cma'] as const)(
    'respects an existing %s closing the same episode without inventing another alta',
    async kind => {
      const x = await setup(true);
      const discharge = x.history.discharges[0];
      if (kind === 'transfers') {
        const transfer = DataFactory.createMockTransfer({
          id: discharge.id,
          bedId: discharge.bedId,
          bedName: discharge.bedName,
          bedType: discharge.bedType,
          patientName: discharge.patientName,
          rut: discharge.rut,
          diagnosis: discharge.diagnosis,
          time: discharge.time,
          clinicalEpisodeId: discharge.clinicalEpisodeId,
          movementDate: discharge.movementDate,
        });
        x.history.transfers = [transfer];
        x.history.discharges = [];
        x.history.beds.R3 = { ...x.applied.record.beds.R3 };
        const finished = await finalizeRayenHistoricalDischarges(
          x.applied,
          x.repository,
          x.queryClient,
          true
        );
        expect(x.history.transfers).toEqual([transfer]);
        expect(x.history.discharges).toHaveLength(0);
        expect(finished.record.discharges).toHaveLength(0);
        expect(finished.record.beds.R3.patientName).toBe('');
      } else {
        const cma = DataFactory.createMockCMA({
          id: discharge.id,
          bedName: discharge.bedName,
          patientName: discharge.patientName,
          rut: discharge.rut,
          diagnosis: discharge.diagnosis,
          clinicalEpisodeId: discharge.clinicalEpisodeId,
          originalBedId: discharge.bedId,
        });
        x.history.cma = [cma];
        x.history.discharges = [];
        x.history.beds.R3 = { ...x.applied.record.beds.R3 };
        const finished = await finalizeRayenHistoricalDischarges(
          x.applied,
          x.repository,
          x.queryClient,
          true
        );
        expect(x.history.cma).toEqual([cma]);
        expect(x.history.discharges).toHaveLength(0);
        expect(finished.record.discharges).toHaveLength(0);
        expect(finished.record.beds.R3.patientName).toBe('');
      }
    }
  );

  it('repairs a filed historical discharge before CUDYR for remaining patients', async () => {
    const x = await setup();
    x.history.beds = { ...x.applied.record.beds };
    expect(
      evaluateDailyRecordClinicalAuthority(x.history, {
        date: x.history.date,
        phase: 'persistence',
      }).status
    ).toBe('blocked');
    const previousDayPort = createMockDailyRecordRepositoryPort({
      ...x.repository,
      getLocalForDateWithMeta: async () => ({
        record: x.history,
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
        writeState: 'none',
      }),
    });
    const plan = await computePreviousDayEdits(
      previousDayPort,
      x.diff,
      x.applied.record.date,
      true
    );
    expect(plan.edits).toMatchObject([{ day: '2026-09-26', reason: 'discharge-day-correction' }]);
    expect(plan.recordedDischarges).toEqual([
      { bedId: 'R3', status: 'Vivo', encounterId: 'episode-departed', correctedDay: '2026-09-26' },
    ]);
    const finished = await finalizeRayenHistoricalDischarges(
      x.applied,
      x.repository,
      x.queryClient,
      true
    );
    expect(x.patch).toHaveBeenCalledTimes(2);
    expect(x.history.discharges).toHaveLength(1);
    expect(finished.record.discharges).toHaveLength(0);
    expect(
      evaluateDailyRecordClinicalAuthority(x.history, {
        date: x.history.date,
        phase: 'persistence',
      }).status
    ).toBe('ok');
    const { operation } = resolveHistoricalCudyrBatchOperation(x.history, 'episode-active', {
      category: 'C2',
      recordedDate: '2026-09-26',
      recordedAt: '2026-09-27T06:00:00Z',
      source: 'Eloísa · Gestión de Camas',
    });
    expect(operation?.target).toMatchObject({ censusDate: '2026-09-26', bedId: 'R2' });
    const replay = await computePreviousDayEdits(
      previousDayPort,
      x.diff,
      x.applied.record.date,
      true
    );
    expect(replay.edits).toEqual([]);
  });

  it('preserves a historical bed reused by another episode and does not clear signed days', async () => {
    const x = await setup();
    x.history.beds.R3 = { ...x.applied.record.beds.R3, clinicalEpisodeId: 'new-episode' };
    await finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient, true);
    expect(x.history.beds.R3.clinicalEpisodeId).toBe('new-episode');
    expect(x.patch).toHaveBeenCalledTimes(1);
    const y = await setup();
    y.history.beds = { ...y.applied.record.beds };
    Object.assign(y.history, { medicalSignature: { signedBy: 'Test' } });
    await expect(
      finalizeRayenHistoricalDischarges(y.applied, y.repository, y.queryClient, true)
    ).rejects.toThrow('firmado');
    expect(y.patch).not.toHaveBeenCalled();
  });

  it('does not free a bed after the operator changes during the last read', async () => {
    const x = await setup();
    x.repository.getAuthoritativeForDate
      .mockResolvedValueOnce(x.history)
      .mockImplementationOnce(async () => {
        setSessionGeneration('another-session');
        setSessionGeneration(null);
        return x.current();
      });
    await expect(
      finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient)
    ).rejects.toThrow('sesión');
    expect(x.patch).not.toHaveBeenCalled();
  });

  it('never clears when the historical movement has not reached the server', async () => {
    const x = await setup();
    x.history.discharges = [];
    await expect(
      finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient)
    ).rejects.toThrow('aún no está confirmado');
    expect(x.patch).not.toHaveBeenCalled();
  });

  it('rejects evidence returned for a different historical date before any clear', async () => {
    const x = await setup();
    x.repository.getAuthoritativeForDate.mockResolvedValueOnce({
      ...x.history,
      date: '2026-09-25',
    });
    await expect(
      finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient, true)
    ).rejects.toMatchObject({ name: 'ConcurrencyError' });
    expect(x.patch).not.toHaveBeenCalled();
  });

  it('cannot clear a different patient who reused the bed', async () => {
    const x = await setup();
    x.replaceRemote({
      ...x.current(),
      beds: {
        ...x.current().beds,
        R3: { ...buildPatient('R3', 'Otro paciente sintético'), clinicalEpisodeId: 'new-episode' },
      },
    });
    await expect(
      finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient)
    ).rejects.toMatchObject({ name: 'ConcurrencyError' });
    expect(x.patch).not.toHaveBeenCalled();
  });

  it('binds the staged occupant to the historical movement before authorizing a clear', async () => {
    const x = await setup();
    x.applied.record = {
      ...x.applied.record,
      beds: {
        ...x.applied.record.beds,
        R3: { ...x.applied.record.beds.R3, clinicalEpisodeId: 'different-episode' },
      },
    };
    x.replaceRemote(x.applied.record);
    await expect(
      finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient)
    ).rejects.toMatchObject({ name: 'ConcurrencyError' });
    expect(x.patch).not.toHaveBeenCalled();
  });

  it('cannot clear a crib added after the census was reviewed', async () => {
    const x = await setup();
    x.replaceRemote({
      ...x.current(),
      beds: {
        ...x.current().beds,
        R3: {
          ...x.current().beds.R3,
          clinicalCrib: { ...buildPatient('R3', 'RN sintético'), clinicalEpisodeId: 'newborn' },
        },
      },
    });
    await expect(
      finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient)
    ).rejects.toMatchObject({ name: 'ConcurrencyError' });
    expect(x.patch).not.toHaveBeenCalled();
  });

  it('requires the newborn movement again on the fresh historical read', async () => {
    const x = await setup();
    const child = { ...buildPatient('R3', 'RN sintético'), clinicalEpisodeId: 'newborn' };
    x.applied.record.beds.R3 = { ...x.applied.record.beds.R3, clinicalCrib: child };
    const entry = {
      ...x.diff.discharges[0],
      associatedClinicalCrib: {
        clinicalEpisodeId: 'newborn',
        patientName: child.patientName,
        rut: child.rut,
      },
    };
    x.applied.deferredHistoricalDischarges = [entry];
    x.history.beds = { ...x.applied.record.beds };
    const withNewborn = {
      ...x.history,
      discharges: [
        ...x.history.discharges,
        buildDischarge(child, { ...entry, encounterId: 'newborn' }, x.history, {
          idFactory: () => 'newborn-movement',
          now: new Date('2026-09-24T12:00:00.000Z'),
          syncRunId: 'test',
        }),
      ],
    };
    x.repository.getAuthoritativeForDate.mockResolvedValueOnce(withNewborn);
    // The next authoritative read contains only the parent movement.
    await expect(
      finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient, true)
    ).rejects.toMatchObject({ name: 'ConcurrencyError' });
    expect(x.patch).not.toHaveBeenCalled();
  });

  it('does not mistake a concurrent bed move for an already completed clear', async () => {
    const x = await setup();
    x.replaceRemote({
      ...x.current(),
      beds: {
        ...x.current().beds,
        R4: { ...x.current().beds.R3, bedId: 'R4' },
        R3: { ...EMPTY_PATIENT, bedId: 'R3' },
      },
    });
    await expect(
      finalizeRayenHistoricalDischarges(x.applied, x.repository, x.queryClient)
    ).rejects.toMatchObject({ name: 'ConcurrencyError' });
    expect(x.patch).not.toHaveBeenCalled();
  });

  it('is idempotent after an accepted clear whose response was lost', async () => {
    const x = await setup();
    x.replaceRemote({
      ...x.current(),
      beds: { ...x.current().beds, R3: { ...EMPTY_PATIENT, bedId: 'R3' } },
    });
    const finished = await finalizeRayenHistoricalDischarges(
      x.applied,
      x.repository,
      x.queryClient
    );
    expect(x.patch).not.toHaveBeenCalled();
    expect(finished.deferredHistoricalDischarges).toEqual([]);
  });

  it('finalizes a historical maternal bed clear when the newborn left via its own independent historical movement', async () => {
    const x = await setup();
    const child = { ...buildPatient('R3', 'RN sintético'), clinicalEpisodeId: 'newborn-indep' };
    x.applied.record.beds.R3 = { ...x.applied.record.beds.R3, clinicalCrib: child };
    x.replaceRemote({
      ...x.current(),
      beds: { ...x.current().beds, R3: { ...x.current().beds.R3, clinicalCrib: child } },
    });
    const entry = {
      ...x.diff.discharges[0],
      associatedClinicalCrib: undefined,
      independentClinicalCribOutcome: {
        clinicalEpisodeId: 'newborn-indep',
        correctedDay: '2026-09-25',
      },
    };
    x.applied.deferredHistoricalDischarges = [entry];
    const earlierDayRecord = DataFactory.createMockDailyRecord('2026-09-25', {
      discharges: [
        buildDischarge(child, { ...entry, encounterId: 'newborn-indep' }, x.history, {
          idFactory: () => 'newborn-earlier-day-movement',
          now: new Date('2026-09-25T12:00:00.000Z'),
          syncRunId: 'test',
        }),
      ],
    });
    const originalGetAuth = x.repository.getAuthoritativeForDate.getMockImplementation();
    x.repository.getAuthoritativeForDate.mockImplementation(async (day: string) =>
      day === '2026-09-25' ? earlierDayRecord : originalGetAuth ? originalGetAuth(day) : x.history
    );

    const finished = await finalizeRayenHistoricalDischarges(
      x.applied,
      x.repository,
      x.queryClient
    );
    expect(finished.record.beds.R3.patientName).toBe('');
    expect(finished.record.beds.R3.clinicalCrib).toBeUndefined();
    expect(finished.deferredHistoricalDischarges).toEqual([]);
  });

  it('defers a replacement admission behind a historical discharge until D-1 is confirmed, then admits it', async () => {
    const x = await setup();
    const replacement: PatientData = {
      ...buildPatient('R3', 'Paciente Reemplazo Sintético'),
      rut: '22.222.222-2',
      clinicalEpisodeId: 'episode-replacement',
    };
    const date = '2026-09-27';
    const baseRecord: DailyRecord = {
      ...buildRecord(date),
      beds: {
        R3: {
          ...buildPatient('R3', 'Paciente histórico sintético'),
          clinicalEpisodeId: 'episode-departed',
          location: 'HOSPITALIZACION',
          bedMode: 'Cuna',
        },
        R2: {
          ...buildPatient('R2', 'Paciente activo sintético'),
          clinicalEpisodeId: 'episode-active',
        },
      },
    };
    let remote = baseRecord;
    const diffWithReplacement: CensusImportDiff = {
      ...x.diff,
      admissions: [{ bedId: 'R3', patient: replacement, isCma: false }],
      summary: { ...x.diff.summary, admissions: 1 },
    };
    const run: RayenSyncRun = {
      id: 'synthetic-historical-run',
      sourceDate: date,
      startedAt: '2026-09-28T03:00:00.000Z',
      by: 'Test',
    };
    const stamp = (record: DailyRecord, appliedDiff: CensusImportDiff) => ({
      record: {
        ...record,
        rayenSync: {
          at: run.startedAt,
          by: run.by,
          runId: run.id,
          status: 'applied' as const,
          changes: {
            admissions: appliedDiff.summary.admissions,
            updates: appliedDiff.summary.updates,
            moves: appliedDiff.summary.moves,
            discharges: appliedDiff.summary.discharges,
            unchanged: appliedDiff.summary.unchanged,
          },
        },
        rayenSyncHistory: [
          {
            ...run,
            completedAt: run.startedAt,
            status: 'applied' as const,
            changes: {
              admissions: appliedDiff.summary.admissions,
              updates: appliedDiff.summary.updates,
              moves: appliedDiff.summary.moves,
              discharges: appliedDiff.summary.discharges,
              unchanged: appliedDiff.summary.unchanged,
            },
          },
        ],
      },
    });
    const applyDiff = createRayenCensusDiffApplication({
      ensureRun: () => run,
      applyRunToRecord: stamp,
      saveDailyRecord: async record => {
        remote = { ...record, lastUpdated: `${record.lastUpdated}-saved` };
        return { record: remote, result: makeConfirmedResult(remote) };
      },
      checkpointRepository: {
        updatePartial: async (_d, partial) => {
          remote = {
            ...remote,
            ...(partial as Partial<DailyRecord>),
            lastUpdated: `${remote.lastUpdated}-cp`,
          };
          return makeConfirmedResult(remote);
        },
      },
      queryClient: x.queryClient,
      loadAuthoritativeRecord: async () => remote,
      loadLocalRecord: async () => ({
        record: null,
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
        writeState: 'none' as const,
      }),
      recordRunPerformance: vi.fn(),
    });

    // Phase 1 alone MUST keep the prior historical occupant and defer the replacement.
    const phase1 = await applyDiff(baseRecord, diffWithReplacement, date, guardAuthoringSession());
    expect(phase1.record.beds.R3.clinicalEpisodeId).toBe('episode-departed');
    expect(phase1.deferredHistoricalDischarges).toHaveLength(1);
    expect(phase1.deferredHistoricalDependentsCount).toBe(1);

    // Full confirmed flow: D-1 already holds the confirmed discharge -> clears R3 -> admits replacement.
    const repo = createMockDailyRecordRepositoryPort({
      getAuthoritativeForDate: async (day: string) => (day === '2026-09-26' ? x.history : remote),
      updatePartial: async (_day, partial) => {
        const nextBeds = { ...remote.beds };
        for (const [key, value] of Object.entries(partial)) {
          if (key.startsWith('beds.')) {
            nextBeds[key.slice(5)] = value as PatientData;
          }
        }
        remote = { ...remote, beds: nextBeds, lastUpdated: `${remote.lastUpdated}-cleared` };
        return makeConfirmedResult(remote);
      },
    });
    remote = baseRecord;
    const confirmed = await applyConfirmedRayenImport({
      applyPreviousDays: false,
      base: baseRecord,
      diff: diffWithReplacement,
      dailyRecord: repo,
      isAdmin: true,
      ensureRun: () => run,
      applyDiff: (rec, d, day) => applyDiff(rec, d, day, guardAuthoringSession()),
      finalizeHistoricalDischarges: res =>
        finalizeRayenHistoricalDischarges(res, repo, x.queryClient, false),
      getFreshRecord: async () => remote,
      replanDiff: async fresh => ({
        ...diffWithReplacement,
        discharges: fresh.beds.R3?.patientName ? diffWithReplacement.discharges : [],
        summary: {
          ...diffWithReplacement.summary,
          discharges: fresh.beds.R3?.patientName ? 1 : 0,
        },
      }),
      clinicalDay: date,
      createId: () => 'id-1',
    });

    expect(confirmed.record.beds.R3.clinicalEpisodeId).toBe('episode-replacement');
    expect(confirmed.applied.admissions).toBe(1);
    expect(confirmed.record.rayenSyncHistory?.[0]?.changes).toMatchObject({
      admissions: 1,
      discharges: 1,
    });
  });

  it('defers prior-day discharges within the 30-day lookback window and skips lookbacks beyond 30 days', async () => {
    const date = '2026-09-27';
    const run: RayenSyncRun = {
      id: 'synthetic-lookback-cap-run',
      sourceDate: date,
      startedAt: '2026-09-27T18:00:00.000Z',
      by: 'Test',
    };
    const withinWindow = {
      ...buildPatient('R3', 'Paciente D30 sintético'),
      clinicalEpisodeId: 'episode-d30',
    };
    const beyondWindow = {
      ...buildPatient('R4', 'Paciente D31 sintético'),
      clinicalEpisodeId: 'episode-d31',
    };
    const active = {
      ...buildPatient('R2', 'Paciente activo sintético'),
      clinicalEpisodeId: 'episode-active',
    };
    let remote: DailyRecord = {
      ...buildRecord(date),
      beds: { R3: withinWindow, R4: beyondWindow, R2: active },
    };
    const diff: CensusImportDiff = {
      admissions: [],
      updates: [],
      moves: [],
      discharges: [
        {
          bedId: 'R3',
          rut: withinWindow.rut,
          patientName: withinWindow.patientName,
          encounterId: withinWindow.clinicalEpisodeId,
          kind: 'alta',
          status: 'Vivo',
          reason: 'administrative-discharge',
          correctedDay: '2026-08-28',
          correctedTime: '15:00',
        },
        {
          bedId: 'R4',
          rut: beyondWindow.rut,
          patientName: beyondWindow.patientName,
          encounterId: beyondWindow.clinicalEpisodeId,
          kind: 'alta',
          status: 'Vivo',
          reason: 'administrative-discharge',
          correctedDay: '2026-08-27',
          correctedTime: '15:00',
        },
      ],
      pendingAdministrativeDischarges: [],
      conflicts: [],
      unchangedCount: 1,
      summary: {
        admissions: 0,
        updates: 0,
        moves: 0,
        discharges: 2,
        pendingAdministrativeDischarges: 0,
        conflicts: 0,
        unchanged: 1,
      },
    };
    const stamp = (record: DailyRecord) => ({
      record: {
        ...record,
        rayenSync: { at: run.startedAt, by: run.by, runId: run.id, status: 'applied' },
        rayenSyncHistory: [{ ...run, completedAt: run.startedAt, status: 'applied' }],
      } as DailyRecord,
    });
    const applyDiff = createRayenCensusDiffApplication({
      ensureRun: () => run,
      applyRunToRecord: stamp,
      saveDailyRecord: async record => {
        remote = { ...record, lastUpdated: '2026-09-27T18:01:00.000Z' };
        return { record: remote, result: makeConfirmedResult(remote) };
      },
      checkpointRepository: {
        updatePartial: async (_d, partial) => {
          remote = { ...remote, ...(partial as Partial<DailyRecord>) };
          return makeConfirmedResult(remote);
        },
      },
      queryClient: new QueryClient(),
      loadAuthoritativeRecord: async () => remote,
      loadLocalRecord: async () => ({
        record: remote,
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
        writeState: 'none' as const,
      }),
      recordRunPerformance: vi.fn(),
    });

    const applied = await applyDiff(remote, diff, date, guardAuthoringSession());

    expect(applied.deferredHistoricalDischarges?.map(entry => entry.bedId)).toEqual(['R3']);
    expect(applied.record.beds.R3.clinicalEpisodeId).toBe('episode-d30');
  });
});
