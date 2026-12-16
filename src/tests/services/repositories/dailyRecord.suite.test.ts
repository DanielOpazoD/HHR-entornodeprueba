import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveAddDischargeMovement } from '@/features/census/controllers/patientMovementCreationController';
import { resolveConflictSnapshotRecoveryState } from '@/features/clinical-conflicts/application/conflictSnapshotRecoveryPresentation';
import { buildMovePatientPatches } from '@/hooks/controllers/bedManagementPatchController';
import { PatientMasterRepository } from '@/services/repositories/PatientMasterRepository';
import { buildConflictAuditSummary } from '@/services/repositories/conflictResolutionAuditSummary';
import { resolveDailyRecordConflict } from '@/services/repositories/conflictResolutionMatrix';
import { syncPatientsToMasterInBackground } from '@/services/repositories/dailyRecordBackgroundMasterSyncController';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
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

  describe('dailyRecordBackgroundMasterSyncController', () => {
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
      const recoveryState = resolveConflictSnapshotRecoveryState({
        date: '2026-07-01',
        snapshotCount: 0,
        snapshotRecovery: {
          status: 'saved',
          snapshotIds: ['cid__remote_premerge', 'cid__incoming_premerge'],
          origins: ['remote_premerge', 'incoming_premerge'],
          ttlMs: 172800000,
        },
      });

      expect(auditSummary.sampleDecisions[0]).toMatchObject({
        path: 'discharges',
        winner: 'merged',
      });
      expect(recoveryState.kind).toBe('saved_but_unavailable');
    });
  });
});
