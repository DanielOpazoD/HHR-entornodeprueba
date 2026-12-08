import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { buildDischargeEntries } from '@/features/census/controllers/patientMovementDischargeMutationController';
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

    it('syncs bed patients, discharges, transfers, and admission backfill in the background', async () => {
      const upsertSpy = vi
        .spyOn(PatientMasterRepository, 'upsertPatient')
        .mockResolvedValue(undefined);
      const appendSpy = vi
        .spyOn(PatientMasterRepository, 'appendHospitalizationEvent')
        .mockResolvedValue(undefined);

      const record = createRecord();

      syncPatientsToMasterInBackground(record);

      expect(upsertSpy).not.toHaveBeenCalled();
      expect(appendSpy).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1000);

      expect(upsertSpy).toHaveBeenCalledTimes(1);
      expect(upsertSpy).toHaveBeenCalledWith({
        rut: '1-9',
        fullName: 'Paciente en cama',
        birthDate: '1980-01-01',
        forecast: 'Fonasa',
        gender: 'Femenino',
      });

      expect(appendSpy).toHaveBeenCalledTimes(5);
      expect(appendSpy).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ rut: '1-9', fullName: 'Paciente en cama' }),
        expect.objectContaining({ type: 'Ingreso', date: '2026-04-10', bedName: 'R1' }),
        { lastAdmission: '2026-04-10' }
      );
      expect(appendSpy).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ rut: '2-7', fullName: 'Paciente alta' }),
        expect.objectContaining({ type: 'Egreso', date: '2026-04-14', bedName: 'R2' }),
        { lastDischarge: '2026-04-14', vitalStatus: 'Fallecido' }
      );
      expect(appendSpy).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({ rut: '2-7', fullName: 'Paciente alta' }),
        expect.objectContaining({ type: 'Ingreso', date: '2026-04-09', bedName: 'R2' }),
        { lastAdmission: '2026-04-09' }
      );
      expect(appendSpy).toHaveBeenNthCalledWith(
        4,
        expect.objectContaining({ rut: '3-5', fullName: 'Paciente traslado' }),
        expect.objectContaining({
          type: 'Traslado',
          date: '2026-04-14',
          bedName: 'R3',
          receivingCenter: 'Hospital Base',
        }),
        undefined
      );
      expect(appendSpy).toHaveBeenNthCalledWith(
        5,
        expect.objectContaining({ rut: '3-5', fullName: 'Paciente traslado' }),
        expect.objectContaining({ type: 'Ingreso', date: '2026-04-08', bedName: 'R3' }),
        { lastAdmission: '2026-04-08' }
      );
    });

    it.each(['owner', 'epoch', 'logout-login'])(
      'stops before the timer after %s changes',
      async change => {
        const upsert = vi
          .spyOn(PatientMasterRepository, 'upsertPatient')
          .mockResolvedValue(undefined);
        const append = vi
          .spyOn(PatientMasterRepository, 'appendHospitalizationEvent')
          .mockResolvedValue(undefined);
        syncPatientsToMasterInBackground(createRecord());
        if (change === 'owner') localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-B');
        if (change === 'epoch') setSessionGeneration('synthetic-B');
        if (change === 'logout-login') {
          setSessionGeneration(null);
          setSessionGeneration('synthetic-A');
        }
        await vi.advanceTimersByTimeAsync(1000);
        expect(upsert).not.toHaveBeenCalled();
        expect(append).not.toHaveBeenCalled();
      }
    );

    it('keeps an upsert already sent and prevents later admissions and movements', async () => {
      let finish!: () => void;
      const upsert = vi.spyOn(PatientMasterRepository, 'upsertPatient').mockImplementation(
        () =>
          new Promise<void>(resolve => {
            finish = resolve;
          })
      );
      const append = vi
        .spyOn(PatientMasterRepository, 'appendHospitalizationEvent')
        .mockResolvedValue(undefined);
      syncPatientsToMasterInBackground(createRecord());
      await vi.advanceTimersByTimeAsync(1000);
      expect(upsert).toHaveBeenCalledTimes(1);
      setSessionGeneration('synthetic-B');
      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(append).not.toHaveBeenCalled();
    });

    it.each([1, 2, 3, 4])(
      'stops every later append when session changes during append %s',
      async count => {
        const upsert = vi
          .spyOn(PatientMasterRepository, 'upsertPatient')
          .mockResolvedValue(undefined);
        const append = vi
          .spyOn(PatientMasterRepository, 'appendHospitalizationEvent')
          .mockImplementation(async () => {
            if (append.mock.calls.length === count) setSessionGeneration('synthetic-B');
          });
        syncPatientsToMasterInBackground(createRecord());
        await vi.advanceTimersByTimeAsync(1000);
        expect(upsert).toHaveBeenCalledTimes(1);
        expect(append).toHaveBeenCalledTimes(count);
      }
    );

    it('swallows non-critical background sync failures', async () => {
      vi.spyOn(PatientMasterRepository, 'upsertPatient').mockRejectedValue(new Error('boom'));
      const appendSpy = vi.spyOn(PatientMasterRepository, 'appendHospitalizationEvent');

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

      expect(appendSpy).not.toHaveBeenCalled();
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
      const { discharges } = buildDischargeEntries({
        patient: budegutu,
        bedId: 'H2C2',
        payload: {
          status: 'Vivo',
          type: 'Domicilio (Habitual)',
          time: '13:24',
          dischargeTarget: 'mother',
        },
        resolvedMovementDate: '2026-07-01',
        createId: () => 'discharge-budegutu-2026-07-01',
      });

      const remote = makeRecord('2026-07-01T13:30:00.000Z');
      remote.discharges = [];
      const local = makeRecord('2026-07-01T13:24:23.000Z');
      local.discharges = discharges;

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
