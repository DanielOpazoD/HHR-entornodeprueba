import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { rebasePendingDailyRecordWrite } from '@/services/repositories/dailyRecordPendingWriteRebase';
import { DataFactory } from '@/tests/factories/DataFactory';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { createDexieSyncQueueStore } from '@/services/storage/sync/dexieSyncQueueStore';
import { ConcurrencyError } from '@/services/storage/firestore/firestoreWriteSupport';
import { createEmptyPatient } from '@/domain/patient/patientFactory';

describe('rebasePendingDailyRecordWrite', () => {
  it.each(['replaced', 'removed'] as const)(
    'drops an old crib draft when the crib is %s',
    change => {
      const date = '2026-08-29';
      const pendingRecord = DataFactory.createMockDailyRecord(date, {
        beds: {
          R1: DataFactory.createMockPatient('R1', {
            clinicalEpisodeId: 'parent-episode',
            pathology: 'Diagnóstico pendiente de la madre',
            clinicalCrib: DataFactory.createMockPatient('R1', {
              clinicalEpisodeId: 'old-crib',
              pathology: 'No copiar a otra cuna',
            }),
          }),
        },
      });
      const currentCrib =
        change === 'removed'
          ? undefined
          : DataFactory.createMockPatient('R1', {
              clinicalEpisodeId: 'new-crib',
              pathology: 'Diagnóstico de la nueva cuna',
            });
      const authoritativeRecord = structuredClone(pendingRecord);
      authoritativeRecord.beds.R1.clinicalCrib = currentCrib;
      const result = rebasePendingDailyRecordWrite({
        authoritativeRecord,
        pendingTask: {
          taskId: 1,
          record: pendingRecord,
          recordRevision: pendingRecord.lastUpdated,
          changedPaths: ['beds.R1'],
        },
        alreadyAppliedPatch:
          change === 'removed'
            ? { 'beds.R1.clinicalCrib': undefined }
            : { 'beds.R1.clinicalCrib.clinicalEpisodeId': 'new-crib' },
      });
      expect(result.record.beds.R1.pathology).toBe('Diagnóstico pendiente de la madre');
      if (currentCrib) {
        expect(result.record.beds.R1.clinicalCrib).toMatchObject({
          clinicalEpisodeId: currentCrib.clinicalEpisodeId,
          patientName: currentCrib.patientName,
          pathology: currentCrib.pathology,
        });
      } else expect(result.record.beds.R1.clinicalCrib).toBeUndefined();
    }
  );

  it('preserves authoritative clinical crib fields under an older pending bed object', () => {
    const date = '2026-08-29';
    const authoritativeCrib = DataFactory.createMockPatient('R1', {
      bedMode: 'Cuna',
      clinicalEpisodeId: 'crib-confirmed',
      patientName: 'RN confirmado',
      devices: ['CVC'],
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          pathology: 'Diagnóstico remoto',
          devices: ['CVC'],
          clinicalCrib: authoritativeCrib,
        }),
      },
    });
    const pendingRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:00:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          pathology: 'Diagnóstico local pendiente',
          devices: ['VVP'],
          clinicalCrib: undefined,
        }),
      },
    });

    const result = rebasePendingDailyRecordWrite({
      authoritativeRecord,
      pendingTask: {
        taskId: 1,
        record: pendingRecord,
        recordRevision: pendingRecord.lastUpdated,
        changedPaths: ['beds.R1'],
      },
      alreadyAppliedPatch: {
        'beds.R1.clinicalCrib.patientName': 'RN confirmado',
        'beds.R1.clinicalCrib.clinicalEpisodeId': 'crib-confirmed',
      },
    });

    expect(result.record.beds.R1.pathology).toBe('Diagnóstico local pendiente');
    expect(result.record.beds.R1.devices).toEqual(['CVC']);
    expect(result.record.beds.R1.clinicalCrib).toMatchObject({
      patientName: 'RN confirmado',
      clinicalEpisodeId: 'crib-confirmed',
      devices: ['CVC'],
    });
  });

  it('blocks a pending bed patch when the authoritative bed belongs to another episode', () => {
    const date = '2026-08-29';
    const pendingRecord = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'patient-a',
          pathology: 'Dato pendiente de A',
        }),
      },
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'patient-b',
          pathology: 'Dato vigente de B',
        }),
        R2: DataFactory.createMockPatient('R2', { clinicalEpisodeId: 'patient-c' }),
      },
    });

    expect(() =>
      rebasePendingDailyRecordWrite({
        authoritativeRecord,
        pendingTask: {
          taskId: 1,
          record: pendingRecord,
          recordRevision: pendingRecord.lastUpdated,
          changedPaths: ['beds.R1'],
        },
        alreadyAppliedPatch: { 'beds.R2.clinicalCrib': null },
      })
    ).toThrow(ConcurrencyError);
    expect(authoritativeRecord.beds.R1.pathology).toBe('Dato vigente de B');
  });

  it('blocks a pending crib field when that crib was replaced', () => {
    const date = '2026-08-29';
    const buildParent = (cribEpisode: string, pathology: string) =>
      DataFactory.createMockPatient('R1', {
        clinicalEpisodeId: 'same-parent',
        clinicalCrib: DataFactory.createMockPatient('R1', {
          bedMode: 'Cuna',
          clinicalEpisodeId: cribEpisode,
          pathology,
        }),
      });
    const pendingRecord = DataFactory.createMockDailyRecord(date, {
      beds: { R1: buildParent('crib-a', 'Dato pendiente de la cuna A') },
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
      beds: {
        R1: buildParent('crib-b', 'Dato vigente de la cuna B'),
        R2: DataFactory.createMockPatient('R2', { clinicalEpisodeId: 'patient-c' }),
      },
    });

    expect(() =>
      rebasePendingDailyRecordWrite({
        authoritativeRecord,
        pendingTask: {
          taskId: 1,
          record: pendingRecord,
          recordRevision: pendingRecord.lastUpdated,
          changedPaths: ['beds.R1.clinicalCrib.pathology'],
        },
        alreadyAppliedPatch: { 'beds.R2.clinicalCrib': null },
      })
    ).toThrow(ConcurrencyError);
  });

  it('drops an old pending bed value when the confirmed clear supersedes that path', () => {
    const date = '2026-08-29';
    const pendingRecord = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', { clinicalEpisodeId: 'patient-a' }),
      },
    });
    const clearedBed = createEmptyPatient('R1');
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
      beds: { R1: clearedBed },
    });

    const result = rebasePendingDailyRecordWrite({
      authoritativeRecord,
      pendingTask: {
        taskId: 1,
        record: pendingRecord,
        recordRevision: pendingRecord.lastUpdated,
        changedPaths: ['beds.R1'],
      },
      alreadyAppliedPatch: { 'beds.R1': clearedBed },
    });

    expect(result.record.beds.R1.patientName).toBe('');
    expect(result.record.beds.R1.clinicalEpisodeId).toBeUndefined();
    // A one-bed clear cannot acknowledge a legacy replacement of all beds.
    // Keep that task for explicit resolution, never silently discard or replay it.
    expect(() =>
      rebasePendingDailyRecordWrite({
        authoritativeRecord,
        pendingTask: {
          taskId: 1,
          record: pendingRecord,
          recordRevision: pendingRecord.lastUpdated,
          changedPaths: ['beds'],
        },
        alreadyAppliedPatch: { 'beds.R1': clearedBed },
      })
    ).toThrow(ConcurrencyError);
  });

  it('keeps structural blocked-bed metadata pending on the same empty slot', () => {
    const date = '2026-08-29';
    const pendingRecord = DataFactory.createMockDailyRecord(date, {
      beds: { R2: { ...createEmptyPatient('R2'), isBlocked: true, blockedReason: 'Aseo' } },
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
      beds: { R2: createEmptyPatient('R2') },
    });

    const result = rebasePendingDailyRecordWrite({
      authoritativeRecord,
      pendingTask: {
        taskId: 1,
        record: pendingRecord,
        recordRevision: pendingRecord.lastUpdated,
        changedPaths: ['beds.R2.isBlocked', 'beds.R2.blockedReason'],
      },
      alreadyAppliedPatch: { activeExtraBeds: [] },
    });

    expect(result.record.beds.R2.isBlocked).toBe(true);
    expect(result.record.beds.R2.blockedReason).toBe('Aseo');
  });

  it('signals total supersession when the applied command covers every pending path', () => {
    const date = '2026-08-29';
    const pendingCrib = DataFactory.createMockPatient('R1', {
      bedMode: 'Cuna',
      clinicalEpisodeId: 'crib-old',
      patientName: 'RN editado localmente',
    });
    const pendingRecord = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          clinicalCrib: pendingCrib,
        }),
      },
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          clinicalCrib: undefined,
        }),
      },
    });

    // Una edición pendiente de la cuna queda totalmente cubierta por la limpieza
    // confirmada de esa misma cuna: no debe quedar tarea que la re-declare.
    const result = rebasePendingDailyRecordWrite({
      authoritativeRecord,
      pendingTask: {
        taskId: 1,
        record: pendingRecord,
        recordRevision: pendingRecord.lastUpdated,
        changedPaths: ['beds.R1.clinicalCrib.patientName'],
      },
      alreadyAppliedPatch: { 'beds.R1.clinicalCrib': null },
    });

    expect(result.pendingPaths).toEqual([]);
  });

  it('declares only genuinely pending paths in the replacement contract', () => {
    const date = '2026-08-29';
    const pendingRecord = DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          pathology: 'Diagnóstico pendiente',
          clinicalCrib: undefined,
        }),
        R2: { ...createEmptyPatient('R2'), isBlocked: true, blockedReason: 'Aseo' },
      },
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          clinicalCrib: undefined,
        }),
        R2: createEmptyPatient('R2'),
      },
    });

    const result = rebasePendingDailyRecordWrite({
      authoritativeRecord,
      pendingTask: {
        taskId: 1,
        record: pendingRecord,
        recordRevision: pendingRecord.lastUpdated,
        changedPaths: ['beds.R1.pathology', 'beds.R2.isBlocked', 'beds.R2.blockedReason'],
      },
      alreadyAppliedPatch: { 'beds.R1.pathology': 'Diagnóstico pendiente' },
    });

    // beds.R1.pathology quedó superseded; los paths de R2 siguen pendientes y son
    // los únicos que el replacement puede volver a declarar como propios.
    expect(result.pendingPaths.sort()).toEqual(['beds.R2.blockedReason', 'beds.R2.isBlocked']);
    expect(result.changedPaths).not.toContain('beds.R1.pathology');
    expect(result.changedPaths.every(path => path.startsWith('beds.R2'))).toBe(true);
  });

  it('preserves explicit pending manual nursing devices on rebase while still protecting Rayen batch-only fields', () => {
    const date = '2026-08-29';
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          devices: ['VVP'],
          deviceDetails: { VVP: { installationDate: date, note: 'Remoto' } },
          clinicalSyncCheckpoint: { version: 2, fingerprintVersion: 1, sources: {} },
        }),
        R2: DataFactory.createMockPatient('R2', { clinicalEpisodeId: 'other-episode' }),
      },
    });
    const pendingRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:00:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          devices: ['VVP', 'CVC'],
          deviceDetails: {
            VVP: { installationDate: date, note: 'Remoto' },
            CVC: { installationDate: date, note: 'Instalado en turno' },
          },
          clinicalSyncCheckpoint: { version: 1, fingerprintVersion: 1, sources: {} },
        }),
        R2: DataFactory.createMockPatient('R2', { clinicalEpisodeId: 'other-episode' }),
      },
    });

    const result = rebasePendingDailyRecordWrite({
      authoritativeRecord,
      pendingTask: {
        taskId: 1,
        record: pendingRecord,
        recordRevision: pendingRecord.lastUpdated,
        changedPaths: [
          'beds.R1.devices',
          'beds.R1.deviceDetails',
          'beds.R1.clinicalSyncCheckpoint',
        ],
      },
      alreadyAppliedPatch: { 'beds.R2.pathology': 'Cambio en otra cama' },
    });

    // Explicit manual device edits survive rebase
    expect(result.record.beds.R1.devices).toEqual(['VVP', 'CVC']);
    expect(result.record.beds.R1.deviceDetails?.CVC?.note).toBe('Instalado en turno');
    // Rayen batch-only clinical fields stay protected by authoritative server state
    expect(result.record.beds.R1.clinicalSyncCheckpoint).toEqual({
      version: 2,
      fingerprintVersion: 1,
      sources: {},
    });
  });
});

describe('atomic authoritative daily-record adoption', () => {
  beforeEach(async () => {
    await hospitalDB.dailyRecords.clear();
    await hospitalDB.syncQueue.clear();
  });

  it('blocks when more than one unresolved task could still write the same date', async () => {
    const date = '2026-08-29';
    const localRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:00:00.000Z',
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
    });
    await hospitalDB.dailyRecords.put(localRecord);
    await hospitalDB.syncQueue.bulkAdd([
      {
        opId: 'processing-write',
        type: 'UPDATE_DAILY_RECORD',
        payload: localRecord,
        timestamp: 1,
        retryCount: 0,
        status: 'PROCESSING',
        key: `daily:${date}`,
      },
      {
        opId: 'pending-write',
        type: 'UPDATE_DAILY_RECORD',
        payload: localRecord,
        timestamp: 2,
        retryCount: 0,
        status: 'PENDING',
        key: `daily:${date}`,
      },
    ]);
    const buildReplacement = vi.fn();

    const result = await createDexieSyncQueueStore().adoptAuthoritativeDailyRecord!(
      authoritativeRecord,
      null,
      buildReplacement
    );

    expect(result).toEqual({ status: 'blocked' });
    expect(buildReplacement).not.toHaveBeenCalled();
    await expect(hospitalDB.dailyRecords.get(date)).resolves.toEqual(localRecord);
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(2);
  });

  it('does not let another owner pending task block authoritative adoption', async () => {
    const date = '2026-08-29';
    const localRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:00:00.000Z',
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
    });
    await hospitalDB.dailyRecords.put(localRecord);
    await hospitalDB.syncQueue.add({
      opId: 'previous-session-write',
      type: 'UPDATE_DAILY_RECORD',
      payload: localRecord,
      timestamp: 1,
      retryCount: 0,
      status: 'PENDING',
      key: `daily:${date}`,
      ownerKey: 'previous-user',
    });
    const buildReplacement = vi.fn();

    const result = await createDexieSyncQueueStore().adoptAuthoritativeDailyRecord!(
      authoritativeRecord,
      'current-user',
      buildReplacement
    );

    expect(result).toEqual({ status: 'adopted', record: authoritativeRecord });
    expect(buildReplacement).not.toHaveBeenCalled();
    await expect(hospitalDB.dailyRecords.get(date)).resolves.toEqual(authoritativeRecord);
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(1);
  });

  it('deletes the pending task in the same transaction on total supersession', async () => {
    const date = '2026-08-29';
    const localRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:00:00.000Z',
    });
    const authoritativeRecord = DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-08-29T10:01:00.000Z',
    });
    await hospitalDB.dailyRecords.put(localRecord);
    await hospitalDB.syncQueue.add({
      opId: 'fully-superseded-write',
      type: 'UPDATE_DAILY_RECORD',
      payload: localRecord,
      timestamp: 1,
      retryCount: 0,
      status: 'PENDING',
      key: `daily:${date}`,
    });
    const buildReplacement = vi.fn(() => ({ record: authoritativeRecord, task: null }));

    const result = await createDexieSyncQueueStore().adoptAuthoritativeDailyRecord!(
      authoritativeRecord,
      null,
      buildReplacement
    );

    expect(result).toEqual({ status: 'adopted', record: authoritativeRecord });
    expect(buildReplacement).toHaveBeenCalledTimes(1);
    await expect(hospitalDB.dailyRecords.get(date)).resolves.toEqual(authoritativeRecord);
    // La tarea no se reemplaza: desaparece, y nada puede reaplicar estado viejo.
    await expect(hospitalDB.syncQueue.toArray()).resolves.toHaveLength(0);
  });
});
