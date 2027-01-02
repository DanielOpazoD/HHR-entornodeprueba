import {
  commit,
  makeBase,
  makeIntent,
  receipt,
  resetSpecialtyStorage,
  save,
  storage,
} from './dailyRecordSpecialtyRecoverySupport';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveAddDischargeMovement } from '@/features/census/controllers/patientMovementCreationController';
import { buildMovePatientPatches } from '@/hooks/controllers/bedManagementPatchController';
import { PatientMasterRepository } from '@/services/repositories/PatientMasterRepository';
import { buildConflictAuditSummary } from '@/services/repositories/conflictResolutionAuditSummary';
import { resolveDailyRecordConflict } from '@/services/repositories/conflictResolutionMatrix';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import { resolveInheritedDailyRecordStaffing } from '@/services/repositories/dailyRecordInitializationSupport';
import { syncPatientsToMasterInBackground } from '@/services/repositories/dailyRecordMasterSyncController';
import {
  getDailyRecordWriteState,
  runExclusiveDailyRecordWrite,
  runWithDailyRecordWriteLock,
  subscribeDailyRecordWriteState,
} from '@/services/repositories/dailyRecordWriteCoordinator';
import {
  buildBlockedWriteResult,
  pendingWriteOutcome,
  sessionEndedWriteOutcome,
  settleWriteResult,
  startWriteResult,
  unrecoverableWriteOutcome,
} from '@/services/repositories/dailyRecordWriteState';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { applyDailyRecordStaffingCompatibility } from '@/services/staff/dailyRecordStaffing';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('dailyRecordBackgroundMasterSyncController', () => {
  const createRecord = (): DailyRecord => ({
    date: '2026-04-14',
    beds: {
      R1: {
        ...createEmptyPatient('R1'),
        isBlocked: false,
        bedMode: 'Cama',
        hasCompanionCrib: false,
        patientName: 'Paciente en cama',
        rut: '1-9',
        age: '46',
        birthDate: '1980-01-01',
        insurance: 'Fonasa',
        biologicalSex: 'Femenino',
        pathology: 'Dx ingreso',
        specialty: Specialty.MEDICINA,
        status: PatientStatus.ESTABLE,
        admissionDate: '2026-04-10',
        hasWristband: true,
        devices: [],
        surgicalComplication: false,
        isUPC: false,
      },
    },
    discharges: [
      {
        id: 'd1',
        movementDate: '2026-04-14',
        rut: '2-7',
        patientName: 'Paciente alta',
        insurance: 'Isapre',
        diagnosis: 'Dx egreso',
        bedName: 'R2',
        bedId: 'R2',
        bedType: 'basica',
        time: '12:00',
        status: 'Fallecido',
        admissionDate: '2026-04-09',
      } as DailyRecord['discharges'][number],
    ],
    transfers: [
      {
        id: 't1',
        movementDate: '2026-04-14',
        rut: '3-5',
        patientName: 'Paciente traslado',
        diagnosis: 'Dx traslado',
        bedName: 'R3',
        bedId: 'R3',
        bedType: 'basica',
        time: '13:00',
        evacuationMethod: 'Ambulancia',
        receivingCenter: 'Hospital Base',
        admissionDate: '2026-04-08',
      } as DailyRecord['transfers'][number],
    ],
    cma: [],
    lastUpdated: '2026-04-14T12:00:00.000Z',
    nurses: [],
    nursesDayShift: [],
    nursesNightShift: [],
    tensDayShift: [],
    tensNightShift: [],
    activeExtraBeds: [],
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.restoreAllMocks();
    localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-A');
    setSessionGeneration('synthetic-A');
  });

  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    setSessionGeneration(null);
  });

  it('syncs bed patients, discharges, transfers, and admission backfill in one deduplicated batch', async () => {
    const batchSpy = vi
      .spyOn(PatientMasterRepository, 'batchSyncMasterEntries')
      .mockResolvedValue(undefined);

    const record = createRecord();

    syncPatientsToMasterInBackground(record);
    expect(batchSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);

    expect(batchSpy).toHaveBeenCalledTimes(1);
    expect(batchSpy).toHaveBeenCalledWith([
      expect.objectContaining({
        rut: '1-9',
        fullName: 'Paciente en cama',
        birthDate: '1980-01-01',
        forecast: 'Fonasa',
        gender: 'Femenino',
        lastAdmission: '2026-04-10',
        events: [expect.objectContaining({ type: 'Ingreso', date: '2026-04-10', bedName: 'R1' })],
      }),
      expect.objectContaining({
        rut: '2-7',
        fullName: 'Paciente alta',
        lastDischarge: '2026-04-14',
        lastAdmission: '2026-04-09',
        vitalStatus: 'Fallecido',
        events: [
          expect.objectContaining({ type: 'Egreso', date: '2026-04-14', bedName: 'R2' }),
          expect.objectContaining({ type: 'Ingreso', date: '2026-04-09', bedName: 'R2' }),
        ],
      }),
      expect.objectContaining({
        rut: '3-5',
        fullName: 'Paciente traslado',
        lastAdmission: '2026-04-08',
        events: [
          expect.objectContaining({
            type: 'Traslado',
            date: '2026-04-14',
            bedName: 'R3',
            receivingCenter: 'Hospital Base',
          }),
          expect.objectContaining({ type: 'Ingreso', date: '2026-04-08', bedName: 'R3' }),
        ],
      }),
    ]);

    // Second identical save in the same session skips all redundant writes.
    syncPatientsToMasterInBackground(record);
    await vi.advanceTimersByTimeAsync(1000);
    expect(batchSpy).toHaveBeenCalledTimes(1);

    // Updating 1 bed syncs only that changed patient.
    const updatedRecord = createRecord();
    updatedRecord.beds.R1.clinicalEpisodeId = '141180';
    syncPatientsToMasterInBackground(updatedRecord);
    await vi.advanceTimersByTimeAsync(1000);
    expect(batchSpy).toHaveBeenCalledTimes(2);
    expect(batchSpy).toHaveBeenLastCalledWith([
      expect.objectContaining({ rut: '1-9', lastClinicalEpisodeId: '141180' }),
    ]);
  });

  it.each(['owner', 'epoch', 'logout-login'])(
    'stops before the timer after %s changes',
    async change => {
      const batchSpy = vi
        .spyOn(PatientMasterRepository, 'batchSyncMasterEntries')
        .mockResolvedValue(undefined);
      syncPatientsToMasterInBackground(createRecord());
      if (change === 'owner') localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-B');
      if (change === 'epoch') setSessionGeneration('synthetic-B');
      if (change === 'logout-login') {
        setSessionGeneration(null);
        setSessionGeneration('synthetic-A');
      }
      await vi.advanceTimersByTimeAsync(1000);
      expect(batchSpy).not.toHaveBeenCalled();
    }
  );

  it('clears cached session fingerprints on session change and does not cache failed or superseded batches', async () => {
    let finish!: () => void;
    const batchSpy = vi
      .spyOn(PatientMasterRepository, 'batchSyncMasterEntries')
      .mockImplementationOnce(
        () =>
          new Promise<void>(resolve => {
            finish = resolve;
          })
      )
      .mockResolvedValue(undefined);

    syncPatientsToMasterInBackground(createRecord());
    await vi.advanceTimersByTimeAsync(1000);
    expect(batchSpy).toHaveBeenCalledTimes(1);

    setSessionGeneration('synthetic-B');
    finish();
    await vi.advanceTimersByTimeAsync(0);

    // New session must sync freshly without reusing previous session fingerprints.
    syncPatientsToMasterInBackground(createRecord());
    await vi.advanceTimersByTimeAsync(1000);
    expect(batchSpy).toHaveBeenCalledTimes(2);
  });

  it('coalesces identical overlapping saves and retries only unconfirmed entries after failure', async () => {
    let fail!: (e: Error) => void;
    const send = vi
      .spyOn(PatientMasterRepository, 'batchSyncMasterEntries')
      .mockImplementationOnce(
        () =>
          new Promise<void>((_, reject) => {
            fail = reject;
          })
      )
      .mockResolvedValue(undefined);
    for (let i = 0; i < 5; i++) syncPatientsToMasterInBackground(createRecord());
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(1);
    fail(new Error('offline'));
    await vi.advanceTimersByTimeAsync(0);
    syncPatientsToMasterInBackground(createRecord());
    await vi.advanceTimersByTimeAsync(1000);
    syncPatientsToMasterInBackground(createRecord());
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it.each(['resolved', 'failed'])('keeps a reversion after an older write %s', async outcome => {
    let finish!: () => void;
    const send = vi
      .spyOn(PatientMasterRepository, 'batchSyncMasterEntries')
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve, reject) => {
            finish = () => (outcome === 'failed' ? reject(new Error('offline')) : resolve());
          })
      )
      .mockResolvedValue(undefined);
    const changed = createRecord();
    changed.beds.R1.patientName = 'Cambio simulado';
    for (const record of [createRecord(), changed, createRecord()]) {
      syncPatientsToMasterInBackground(record);
      await vi.advanceTimersByTimeAsync(1000);
    }
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledTimes(3);
    expect(send).toHaveBeenLastCalledWith([
      expect.objectContaining({ fullName: 'Paciente en cama' }),
    ]);
    syncPatientsToMasterInBackground(createRecord());
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('swallows non-critical background sync failures and allows retry on next save', async () => {
    const batchSpy = vi
      .spyOn(PatientMasterRepository, 'batchSyncMasterEntries')
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(undefined);

    const record: DailyRecord = {
      date: '2026-04-14',
      beds: {
        R1: {
          ...createEmptyPatient('R1'),
          isBlocked: false,
          bedMode: 'Cama',
          hasCompanionCrib: false,
          patientName: 'Paciente en cama',
          rut: '1-9',
          age: '46',
          pathology: '',
          specialty: Specialty.MEDICINA,
          status: PatientStatus.ESTABLE,
          admissionDate: '2026-04-10',
          hasWristband: true,
          devices: [],
          surgicalComplication: false,
          isUPC: false,
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-04-14T12:00:00.000Z',
      nurses: [],
      nursesDayShift: [],
      nursesNightShift: [],
      tensDayShift: [],
      tensNightShift: [],
      activeExtraBeds: [],
    };

    expect(() => syncPatientsToMasterInBackground(record)).not.toThrow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(batchSpy).toHaveBeenCalledTimes(1);

    // Failed batch did not poison the session fingerprint cache.
    syncPatientsToMasterInBackground(record);
    await vi.advanceTimersByTimeAsync(1000);
    expect(batchSpy).toHaveBeenCalledTimes(2);
  });
});

describe('dailyRecordCensusIncidentRegression', () => {
  const makeRecord = (lastUpdated: string): DailyRecord =>
    ({
      date: '2026-07-01',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      nurses: [],
      activeExtraBeds: [],
      lastUpdated,
    }) as DailyRecord;

  describe('daily record census incident regression', () => {
    it('keeps the July 1 movement/discharge/conflict evidence contract coherent', () => {
      const pierreJeanRecord = makeRecord('2026-07-01T13:00:00.000Z');
      pierreJeanRecord.beds = {
        H2C1: {
          ...createEmptyPatient('H2C1'),
          patientName: 'Pierre-jean',
          rut: '25DF52626',
          pathology: 'Celulitis pie izquierdo',
          location: 'Sala Hospitalizados',
        },
        H2C2: {
          ...createEmptyPatient('H2C2'),
          patientName: '',
          rut: '',
          pathology: '',
          location: 'Sala Hospitalizados',
        },
      };

      const movePatch = buildMovePatientPatches(pierreJeanRecord, 'H2C1', 'H2C2');

      expect(movePatch?.['beds.H2C2']).toEqual(
        expect.objectContaining({
          patientName: 'Pierre-jean',
          rut: '25DF52626',
          pathology: 'Celulitis pie izquierdo',
        })
      );

      const budegutu = {
        ...createEmptyPatient('H2C2'),
        patientName: 'Budegutu Osimap Lupeba',
        rut: '10.000.105-5',
        pathology: 'Diagnóstico de egreso',
        admissionDate: '2026-06-28',
        location: 'Sala Hospitalizados',
      };
      const local = makeRecord('2026-07-01T13:24:23.000Z');
      const discharge = resolveAddDischargeMovement({
        record: { ...local, beds: { H2C2: budegutu } },
        bedsCatalog: [],
        bedId: 'H2C2',
        createEmptyPatient,
        createId: () => 'discharge-budegutu-2026-07-01',
        payload: {
          status: 'Vivo',
          type: 'Domicilio (Habitual)',
          time: '13:24',
          dischargeTarget: 'mother',
        },
      });
      if (!discharge.ok) throw new Error(discharge.error.code);

      const remote = makeRecord('2026-07-01T13:30:00.000Z');
      remote.discharges = [];
      local.discharges = discharge.value.updatedRecord.discharges;

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.discharges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'discharge-budegutu-2026-07-01',
            patientName: 'Budegutu Osimap Lupeba',
            rut: '10.000.105-5',
            diagnosis: 'Diagnóstico de egreso',
          }),
        ])
      );

      const auditSummary = buildConflictAuditSummary(
        ['beds.H2C1', 'beds.H2C2', 'discharges'],
        '2026-03-v3',
        [
          {
            path: 'discharges',
            strategy: 'merge_array_by_id',
            winner: 'merged',
            reason: 'remote_snapshot_priority_preserve_local_movements',
          },
        ]
      );
      expect(auditSummary.sampleDecisions[0]).toMatchObject({
        path: 'discharges',
        winner: 'merged',
      });
    });
  });
});

describe('dailyRecordSpecialtyLatency', () => {
  beforeEach(resetSpecialtyStorage);

  describe('manual specialty save reads', () => {
    it.each([undefined, 'invalid', -1])(
      'retains the fresh read for legacy revision %s',
      async revision => {
        const base = { ...makeBase(), meta: revision === undefined ? undefined : { revision } };
        const remote = makeBase();
        const committed = commit(remote, makeIntent(), 'confirmed');
        storage.read.mockResolvedValue(remote);
        storage.write.mockResolvedValue(receipt(committed));
        expect((await save(base)).confirmedRecord).toEqual(committed);
        expect(storage.read).toHaveBeenCalledTimes(1);
        expect(storage.read.mock.invocationCallOrder[0]).toBeLessThan(
          storage.write.mock.invocationCallOrder[0]
        );
      }
    );

    it('rejects a changed episode before sending an unversioned legacy decision', async () => {
      const base = { ...makeBase(), meta: undefined };
      const remote = makeBase();
      remote.beds.R1.clinicalEpisodeId = 'replacement';
      storage.read.mockResolvedValue(remote);
      await expect(save(base)).rejects.toThrow();
      expect(storage.write).not.toHaveBeenCalled();
      expect(storage.adopt).not.toHaveBeenCalled();
    });

    it('uses the higher locally adopted revision even when its timestamp is earlier', async () => {
      const base = makeBase();
      const local = {
        ...makeBase(),
        meta: { revision: 3 },
        lastUpdated: '2026-02-18T08:00:00.000Z',
      };
      storage.localRead.mockResolvedValue(local);
      storage.write.mockResolvedValue(receipt(commit(local, makeIntent(), 'confirmed')));
      expect((await save(base)).state).toBe('confirmed');
      expect(storage.write.mock.calls[0][2]).toBe(local.lastUpdated);
      expect(storage.write.mock.calls[0][3].syncContract.baseRevision).toBe(3);
      expect(storage.read).not.toHaveBeenCalled();
    });

    it.each([undefined, 0, 1])(
      'ignores local revision %s with a future client timestamp',
      async revision => {
        const base = makeBase();
        storage.localRead.mockResolvedValue({
          ...base,
          meta: { revision },
          lastUpdated: '2099-01-01T00:00:00.000Z',
        });
        storage.write.mockResolvedValue(receipt(commit(base, makeIntent(), 'confirmed')));
        expect((await save(base)).state).toBe('confirmed');
        expect(storage.write.mock.calls[0][2]).toBe(base.lastUpdated);
        expect(storage.write.mock.calls[0][3].syncContract.baseRevision).toBe(1);
        expect(storage.read).not.toHaveBeenCalled();
      }
    );

    it.each(['bed', 'clinicalCrib'] as const)(
      'retries %s local read before confirming against the explicit CAS base',
      async target => {
        const base = makeBase(target);
        const original = structuredClone(base);
        const failure = new Error('local unavailable');
        storage.localRead.mockRejectedValue(failure);
        storage.write.mockResolvedValue(receipt(commit(base, makeIntent(target), 'confirmed')));

        expect((await save(base, makeIntent(target))).state).toBe('confirmed');
        expect(storage.localRead).toHaveBeenCalledTimes(2);

        expect(base).toEqual(original);
        expect(storage.read).not.toHaveBeenCalled();
        expect(storage.write).toHaveBeenCalledTimes(1);
        expect(storage.adopt).toHaveBeenCalledTimes(1);
        expect(storage.queue).not.toHaveBeenCalled();
      }
    );

    it.each(
      (['bed', 'clinicalCrib'] as const).flatMap(target =>
        ['legacy', 'split'].map(mode => ({ target, mode }))
      )
    )(
      'confirms $target ($mode) from the observed version without a redundant server read',
      async ({ target, mode }) => {
        const base = makeBase(target);
        if (mode === 'split') base.clinicalDerivedLayout = { version: 1, generation: 'synthetic' };
        const intent = makeIntent(target);
        const committed = commit(base, intent, 'synthetic-confirmed-decision');
        let confirm!: () => void;
        storage.read.mockResolvedValue(base);
        storage.write.mockImplementation(
          () =>
            new Promise(resolve => {
              confirm = () => resolve(receipt(committed));
            })
        );
        const pending = save(base, intent);
        await vi.waitFor(() => expect(storage.write).toHaveBeenCalledTimes(1));
        const readsBeforeConfirmation = storage.read.mock.calls.length;
        expect(storage.adopt).not.toHaveBeenCalled();
        expect(storage.queue).not.toHaveBeenCalled();
        confirm();
        expect((await pending).confirmedRecord).toEqual(committed);
        expect(committed.clinicalDerivedLayout).toEqual(base.clinicalDerivedLayout);
        expect(readsBeforeConfirmation).toBe(0);
        expect(storage.read).not.toHaveBeenCalled();
      }
    );
  });
});

describe('dailyRecordStaffingDomainService', () => {
  const buildRecord = (date: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: `${date}T08:00:00.000Z`,
      nurses: ['', ''],
      nursesDayShift: ['', ''],
      nursesNightShift: ['', ''],
      tensDayShift: ['', '', ''],
      tensNightShift: ['', '', ''],
      activeExtraBeds: [],
    }) as DailyRecord;

  it('leaves all next-day clinical staffing vacant', () => {
    const previous = buildRecord('2026-02-18');
    previous.nursesNightShift = ['N1', 'N2'];
    previous.tensNightShift = ['T1', 'T2', 'T3'];

    const result = resolveInheritedDailyRecordStaffing(previous);

    expect(result.nursesDay).toEqual(['', '']);
    expect(result.nursesNight).toEqual(['', '']);
    expect(result.tensDay).toEqual(['', '', '']);
    expect(result.tensNight).toEqual(['', '', '']);
  });

  it('does not carry previous night receivers into next-day nurses', () => {
    const previous = buildRecord('2026-02-18');
    previous.nursesNightShift = ['Entrega 1', 'Entrega 2'];
    previous.handoffNightReceives = ['Recibe 1', 'Recibe 2'];

    const result = resolveInheritedDailyRecordStaffing(previous);

    expect(result.nursesDay).toEqual(['', '']);
  });

  it('does not fall back to legacy day nurses when opening a new day', () => {
    const previous = buildRecord('2026-02-18');
    previous.nurses = ['Legacy A', 'Legacy B'];

    const result = resolveInheritedDailyRecordStaffing(previous);

    expect(result.nursesDay).toEqual(['', '']);
  });

  it('mirrors legacy staffing into canonical day shift compatibility shape', () => {
    const compat = applyDailyRecordStaffingCompatibility({
      ...buildRecord('2026-02-18'),
      nurses: ['Legacy A', 'Legacy B'],
      nurseName: 'Legacy Principal',
      nursesDayShift: ['', ''],
    });

    expect(compat.nursesDayShift).toEqual(['Legacy A', 'Legacy B']);
    expect(compat.nurses).toEqual(['Legacy A', 'Legacy B']);
  });
});

describe('dailyRecordWriteCoordinator', () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(next => {
      resolve = next;
    });
    return { promise, resolve };
  };

  it('publishes the active owner only after its turn starts and reuses idle snapshots', async () => {
    const date = '2026-09-02';
    const idle = getDailyRecordWriteState(date);
    const started = deferred();
    const releaseOrdinary = deferred();
    const releaseClinical = deferred();
    const observations: ReturnType<typeof getDailyRecordWriteState>[] = [];
    const unsubscribe = subscribeDailyRecordWriteState(date, () => {
      observations.push(getDailyRecordWriteState(date));
    });
    const ordinary = runExclusiveDailyRecordWrite(date, async () => {
      started.resolve();
      await releaseOrdinary.promise;
    });
    await started.promise;
    const clinical = runExclusiveDailyRecordWrite(
      date,
      async lease => {
        await runWithDailyRecordWriteLock(date, lease, async () => undefined);
        await releaseClinical.promise;
      },
      { kind: 'clinical_sync' }
    );
    expect(getDailyRecordWriteState(date)).toEqual({ pendingCount: 2, activeKind: 'ordinary' });
    expect(getDailyRecordWriteState(date)).toBe(getDailyRecordWriteState(date));
    releaseOrdinary.resolve();
    await ordinary;
    await vi.waitFor(() => expect(getDailyRecordWriteState(date).activeKind).toBe('clinical_sync'));
    releaseClinical.resolve();
    await clinical;
    expect(getDailyRecordWriteState(date)).toBe(idle);
    expect(observations).toContainEqual({ pendingCount: 1, activeKind: 'clinical_sync' });
    unsubscribe();
    const count = observations.length;
    await runExclusiveDailyRecordWrite(date, async () => undefined);
    expect(observations).toHaveLength(count);
  });

  it('releases a rejected turn even if a state observer throws', async () => {
    const date = '2026-09-03';
    const unsubscribe = subscribeDailyRecordWriteState(date, () => {
      throw new Error('observer');
    });
    const failed = runExclusiveDailyRecordWrite(
      date,
      async () => {
        throw new Error('write');
      },
      { kind: 'structural_sync' }
    );
    const next = vi.fn(async () => undefined);
    const nextTurn = runExclusiveDailyRecordWrite(date, next);
    await expect(failed).rejects.toThrow('write');
    await nextTurn;
    expect(next).toHaveBeenCalledOnce();
    expect(getDailyRecordWriteState(date)).toEqual({ pendingCount: 0, activeKind: null });
    unsubscribe();
  });

  it('keeps an ordinary same-day write behind the complete structural critical section', async () => {
    const structuralStarted = deferred();
    const releaseStructural = deferred();
    const ordinaryWrite = vi.fn(async () => undefined);

    const structural = runExclusiveDailyRecordWrite('2026-08-17', async lease => {
      structuralStarted.resolve();
      await releaseStructural.promise;
      await runWithDailyRecordWriteLock('2026-08-17', lease, async () => undefined);
    });
    await structuralStarted.promise;
    const ordinary = runWithDailyRecordWriteLock('2026-08-17', undefined, ordinaryWrite);

    await Promise.resolve();
    expect(ordinaryWrite).not.toHaveBeenCalled();
    releaseStructural.resolve();
    await Promise.all([structural, ordinary]);
    expect(ordinaryWrite).toHaveBeenCalledOnce();
  });

  it('does not serialize independent census dates', async () => {
    const releaseFirstDate = deferred();
    const secondDateWrite = vi.fn(async () => undefined);
    const first = runExclusiveDailyRecordWrite('2026-08-17', async () => {
      await releaseFirstDate.promise;
    });

    await runWithDailyRecordWriteLock('2026-08-16', undefined, secondDateWrite);
    expect(secondDateWrite).toHaveBeenCalledOnce();
    releaseFirstDate.resolve();
    await first;
  });
});

describe('dailyRecordWriteState', () => {
  const DATE = '2026-04-16';

  const started = startWriteResult(DATE);
  const stored: DailyRecordWriteResult = { ...started, savedHere: true };
  const confirmed: DailyRecordWriteResult = {
    ...stored,
    state: 'confirmed',
    localCopy: 'current',
  };

  /** What a caller reads from the result: whether a copy stayed here, and the write's state. */
  const seen = (result: DailyRecordWriteResult) => {
    const { savedHere } = result;
    if (result.state === 'confirmed') return [savedHere, result.state, result.localCopy];
    if (result.state === 'local') return [savedHere, result.state, result.cause];
    return [savedHere, result.state, result.reason];
  };

  it('starts with nothing stored', () => {
    expect(seen(started)).toEqual([false, 'local', 'stored']);
  });

  it.each<
    [string, DailyRecordWriteResult, (current: DailyRecordWriteResult) => unknown, unknown[]]
  >([
    [
      'queued for an automatic retry',
      stored,
      c => pendingWriteOutcome(c, 'retrying'),
      [true, 'local', 'retrying'],
    ],
    [
      'merged with the remote copy',
      stored,
      c => pendingWriteOutcome(c, 'merged'),
      [true, 'local', 'merged'],
    ],
    [
      'queued after the server took it',
      confirmed,
      c => pendingWriteOutcome(c, 'retrying'),
      [true, 'confirmed', 'current'],
    ],
    ['kept here for review', stored, unrecoverableWriteOutcome, [true, 'held', 'needs_review']],
    [
      'unrecoverable after the server took it',
      confirmed,
      unrecoverableWriteOutcome,
      [true, 'confirmed', 'stale'],
    ],
    [
      'lost before any copy',
      started,
      unrecoverableWriteOutcome,
      [false, 'not_saved', 'local_failed'],
    ],
    [
      'kept for its author when the session ended',
      stored,
      sessionEndedWriteOutcome,
      [true, 'held', 'session_changed'],
    ],
    [
      'kept for its author after the server took it',
      confirmed,
      sessionEndedWriteOutcome,
      [true, 'held', 'session_changed'],
    ],
    [
      'never stored when the session ended first',
      started,
      sessionEndedWriteOutcome,
      [false, 'not_saved', 'session_changed'],
    ],
  ])('a write %s settles in one state', (_, current, outcome, expected) => {
    expect(
      seen(settleWriteResult(current, outcome(current) as Parameters<typeof settleWriteResult>[1]))
    ).toEqual(expected);
  });

  it('replaces the message, error and conflict mark only with a decision', () => {
    const blockingError = new Error('conflicto sintetico');
    const decided = settleWriteResult(
      { ...confirmed, confirmedRecord: { date: DATE } as never },
      { state: 'held', reason: 'needs_review' },
      { userSafeMessage: 'revisar', blockingError, concurrencyConflict: true }
    );
    expect(decided).toMatchObject({
      state: 'held',
      reason: 'needs_review',
      userSafeMessage: 'revisar',
      blockingError,
      concurrencyConflict: true,
      confirmedRecord: { date: DATE },
    });
    expect(decided).not.toHaveProperty('localCopy');

    const kept = settleWriteResult(decided, { state: 'held', reason: 'session_changed' });
    expect(kept).toMatchObject({ userSafeMessage: 'revisar', concurrencyConflict: true });

    const cleared = settleWriteResult(decided, { state: 'local', cause: 'retrying' }, {});
    expect(cleared).not.toHaveProperty('concurrencyConflict');
    expect(cleared.blockingError).toBeUndefined();
    expect(cleared).not.toHaveProperty('reason');
  });

  it('builds a blocked result with no copy anywhere and the producer error', () => {
    const blockingError = new Error('Regla clinica invalida');

    expect(buildBlockedWriteResult(DATE, 'Regla clinica invalida', blockingError)).toEqual({
      date: DATE,
      savedHere: false,
      state: 'not_saved',
      reason: 'blocked',
      userSafeMessage: 'Regla clinica invalida',
      blockingError,
    });
  });
});
