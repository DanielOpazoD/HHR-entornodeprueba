import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore, Transaction } from 'firebase/firestore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import * as authorityClient from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import { createFirestoreSyncTransport } from '@/services/storage/sync/firestoreSyncTransport';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import {
  createClinicalSyncCensusRecord,
  createClinicalSyncPatient,
} from '@/tests/support/clinicalSyncSimulator/clinicalSyncSimulatorFixtures';

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  transaction: vi.fn(),
  set: vi.fn(),
  transactionRead: vi.fn(),
  saveCallable: vi.fn(),
  updateRecordPartial: vi.fn(),
}));

vi.mock('firebase/firestore', async original => ({
  ...(await original<typeof import('firebase/firestore')>()),
  getDoc: mocks.read,
  getDocFromServer: mocks.read,
  runTransaction: mocks.transaction,
}));

vi.mock('@/services/storage/firestore/firestoreShared', async original => ({
  ...(await original<typeof import('@/services/storage/firestore/firestoreShared')>()),
  getRecordDocRef: () => ({ id: 'synthetic-authority-replay' }),
}));

vi.mock('@/services/storage/firestore/firestoreRecordWrites', () => ({
  updateRecordPartial: mocks.updateRecordPartial,
}));

const DATE = '2026-05-13';
const BASE_VERSION = '2026-05-13T08:00:00.000Z';

const makeTask = (record: DailyRecord, opId: string): SyncTask => ({
  opId,
  type: 'UPDATE_DAILY_RECORD',
  payload: record,
  timestamp: 1,
  retryCount: 0,
  status: 'PENDING',
  syncContract: {
    mutationId: `${opId}-mutation`,
    clientId: 'synthetic-pc',
    tabId: 'synthetic-pc-tab-1',
    expectedVersion: BASE_VERSION,
    changedPaths: ['*'],
  },
});

const replay = (task: SyncTask) =>
  createFirestoreSyncTransport({
    getDb: () => ({}) as Firestore,
    ready: Promise.resolve(),
  }).run(task);

describe('sync queue replay respects unified clinical authority rules (ID-01)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.read.mockResolvedValue({ exists: () => false, data: () => undefined });
    mocks.transactionRead.mockResolvedValue({ exists: () => false, data: () => undefined });
    mocks.transaction.mockImplementation(async (_db, callback) =>
      callback({ get: mocks.transactionRead, set: mocks.set } as unknown as Transaction)
    );
    mocks.saveCallable.mockImplementation(async ({ record }: { record: DailyRecord }) => {
      const committedLastUpdated = '2026-05-13T09:00:00.000Z';
      return {
        date: record.date,
        lastUpdated: committedLastUpdated,
        recordState: {
          lastUpdated: committedLastUpdated,
          record: { ...record, lastUpdated: committedLastUpdated },
        },
      };
    });
    vi.spyOn(authorityClient, 'saveDailyRecordWithClinicalAuthorityCallable').mockImplementation(
      mocks.saveCallable
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('replays a record with two distinct undocumented patients sharing admission date and time', async () => {
    const record = createClinicalSyncCensusRecord({
      date: DATE,
      lastUpdated: BASE_VERSION,
      beds: {
        R1: createClinicalSyncPatient('R1', {
          patientName: 'Paciente Sintetico A',
          rut: '',
          clinicalEpisodeId: undefined,
          admissionDate: DATE,
          admissionTime: '08:00',
        }),
        R2: createClinicalSyncPatient('R2', {
          patientName: 'Paciente Sintetico B',
          rut: '',
          clinicalEpisodeId: undefined,
          admissionDate: DATE,
          admissionTime: '08:00',
        }),
      },
    });

    await expect(replay(makeTask(record, 'allow-distinct-no-rut'))).resolves.toBeDefined();
    expect(mocks.saveCallable).toHaveBeenCalledTimes(1);
  });

  it('blocks replay when an active bed and discharge share normalized name and admission context without document or episode id', async () => {
    const patient = createClinicalSyncPatient('R1', {
      patientName: 'Paciente Sintetico Cerrado',
      rut: '',
      clinicalEpisodeId: undefined,
      admissionDate: DATE,
      admissionTime: '08:00',
    });
    const record = createClinicalSyncCensusRecord({
      date: DATE,
      lastUpdated: BASE_VERSION,
      beds: { R1: patient },
      discharges: [
        {
          id: 'discharge-closed-no-rut',
          bedId: 'R1',
          bedName: 'R1',
          bedType: 'Cama',
          patientName: 'paciente sintetico cerrado',
          rut: '',
          diagnosis: 'Diagnostico',
          admissionDate: DATE,
          time: '11:00',
          status: 'Vivo',
          originalData: patient,
        },
      ],
    });

    await expect(replay(makeTask(record, 'block-closed-no-rut'))).rejects.toThrow(ConcurrencyError);
    expect(mocks.saveCallable).not.toHaveBeenCalled();
  });

  it('replays only the remaining plain day field when an earlier bed edit in the same task is already applied remotely', async () => {
    const patient = createClinicalSyncPatient('R1', {
      patientName: 'Paciente Sintetico Lost Ack',
      rut: '12.345.678-5',
      clinicalEpisodeId: 'synthetic-episode-r1',
      pathology: 'B1',
      admissionDate: DATE,
    });
    const remoteRecord = {
      ...createClinicalSyncCensusRecord({
        date: DATE,
        lastUpdated: '2026-05-13T08:05:00.000Z',
        handoffNovedadesDayShift: '',
        handoffNovedadesNightShift: 'A3',
        beds: { R1: patient },
      }),
      meta: {
        revision: 2,
        updatedAt: '2026-05-13T08:02:00.000Z',
        lastMutationId: 'mut-b1',
        lastChangedPaths: ['beds.R1.pathology'],
      },
    };
    const queuedRecord = createClinicalSyncCensusRecord({
      date: DATE,
      lastUpdated: BASE_VERSION,
      handoffNovedadesDayShift: 'B2',
      handoffNovedadesNightShift: '',
      beds: { R1: patient },
    });
    const committedRecord = {
      ...remoteRecord,
      handoffNovedadesDayShift: 'B2',
      lastUpdated: '2026-05-13T08:06:00.000Z',
    };
    mocks.read.mockResolvedValue({ exists: () => true, data: () => remoteRecord });
    mocks.updateRecordPartial.mockResolvedValue({
      recordState: { lastUpdated: committedRecord.lastUpdated, record: committedRecord },
    });

    const task: SyncTask = {
      opId: 'compacted-lost-ack-plain-field',
      type: 'UPDATE_DAILY_RECORD',
      payload: queuedRecord,
      timestamp: 1,
      retryCount: 0,
      status: 'PENDING',
      patchBaseValues: {
        'beds.R1.pathology': '',
        handoffNovedadesDayShift: '',
      },
      syncContract: {
        mutationId: 'mut-b2',
        mutationIds: ['mut-b1', 'mut-b2'],
        clientId: 'synthetic-pc',
        tabId: 'synthetic-pc-tab-1',
        expectedVersion: BASE_VERSION,
        baseRevision: 1,
        changedPaths: ['beds.R1.pathology', 'handoffNovedadesDayShift'],
      },
    };

    const result = await replay(task);

    expect(result).toEqual({ authoritativeRecord: docToRecord(committedRecord, DATE) });
    expect(mocks.saveCallable).not.toHaveBeenCalled();
    expect(mocks.updateRecordPartial).toHaveBeenCalledTimes(1);
    expect(mocks.updateRecordPartial).toHaveBeenCalledWith(
      DATE,
      { handoffNovedadesDayShift: 'B2' },
      BASE_VERSION,
      expect.objectContaining({
        returnCommittedRecord: true,
        syncContract: expect.objectContaining({
          changedPaths: ['handoffNovedadesDayShift'],
        }),
      })
    );
  });
});
