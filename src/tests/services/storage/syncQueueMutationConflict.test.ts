import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as authorityClient from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
const { mockAuthorityCallable } = vi.hoisted(() => ({
  mockAuthorityCallable: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  const { createSingleAttemptFirestoreMock } =
    await import('./singleAttemptFirestoreTransactionMock');
  return { ...actual, ...createSingleAttemptFirestoreMock() };
});

vi.mock('@/services/storage/firestore/firestoreShared', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/services/storage/firestore/firestoreShared')>();
  return {
    ...actual,
    getRecordDocRef: vi.fn(() => ({ id: 'sync-test-doc-ref' })),
    sanitizeForFirestore: vi.fn(value => value),
  };
});

import { getDoc, setDoc } from 'firebase/firestore';
import { processSyncQueue } from '@/services/storage/sync';
import { queueSyncTask } from '@/tests/support/syncQueueTestSupport';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const makeRecord = (date: string, marker: string): DailyRecord => ({
  date,
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: marker,
  nurses: [],
  activeExtraBeds: [],
});

describe('sync queue mutation conflicts', () => {
  beforeEach(async () => {
    await hospitalDB.syncQueue.clear();
    vi.clearAllMocks();
    mockAuthorityCallable.mockImplementation(async ({ record }: { record: DailyRecord }) => ({
      recordState: { record, lastUpdated: record.lastUpdated, meta: {} },
    }));
    vi.spyOn(authorityClient, 'saveDailyRecordWithClinicalAuthorityCallable').mockImplementation(
      (...args) => mockAuthorityCallable(...args)
    );
    vi.mocked(getDoc).mockResolvedValue({
      exists: () => false,
      data: () => undefined,
    } as Awaited<ReturnType<typeof getDoc>>);
    vi.mocked(setDoc).mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps stale tasks in conflict when the remote mutation changed the same path', async () => {
    const local = makeRecord('2025-01-22', '2025-01-22T10:10:00.000Z');
    local.beds.R1 = {
      bedId: 'R1',
      patientName: 'Paciente Sync',
      rut: '11.111.111-1',
      age: '40a',
      pathology: 'Diagnostico local same-path',
      specialty: 'Medicina',
      status: 'Estable',
      admissionDate: '2025-01-22',
      isBlocked: false,
      bedMode: 'Cama',
      hasCompanionCrib: false,
      hasWristband: true,
      devices: [],
      surgicalComplication: false,
      isUPC: false,
    } as DailyRecord['beds'][string];

    const remote = makeRecord('2025-01-22', '2025-01-22T10:20:00.000Z');
    remote.beds.R1 = {
      ...local.beds.R1,
      pathology: 'Diagnostico remoto same-path',
    };
    (remote as DailyRecord & { meta: Record<string, unknown> }).meta = {
      revision: 5,
      lastMutationId: 'remote-mutation',
      lastChangedPaths: ['beds.R1.pathology'],
    };

    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => ({ ...remote }),
    } as Awaited<ReturnType<typeof getDoc>>);

    await queueSyncTask('UPDATE_DAILY_RECORD', local, {
      contexts: ['clinical'],
      origin: 'partial_update_retry',
      syncContract: {
        expectedVersion: '2025-01-22T10:00:00.000Z',
        changedPaths: ['beds.R1.pathology'],
        mutationId: 'local-mutation',
      },
    });

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await processSyncQueue();

    expect(setDoc).not.toHaveBeenCalled();
    const [task] = await hospitalDB.syncQueue.toArray();
    expect(task.status).toBe('CONFLICT');
    expect(task.lastErrorCategory).toBe('conflict');
    expect(task.error).toContain('same changed path');
  });

  it('fails closed to CONFLICT when a stale task lacks a verifiable patch base instead of client-side 3-way auto-merge', async () => {
    const local = makeRecord('2025-01-23', '2025-01-23T10:10:00.000Z');
    local.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
      { id: 'discharge-local', bedId: 'R1', patientName: 'Alta local' },
    ]);

    const remote = makeRecord('2025-01-23', '2025-01-23T10:20:00.000Z');
    remote.discharges = asStoredDailyRecordShape<DailyRecord['discharges']>([
      { id: 'discharge-remote', bedId: 'R4', patientName: 'Alta remota' },
    ]);
    (remote as DailyRecord & { meta: Record<string, unknown> }).meta = {
      revision: 5,
      lastMutationId: 'remote-movement-mutation',
      lastChangedPaths: ['discharges'],
    };

    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => ({ ...remote }),
    } as Awaited<ReturnType<typeof getDoc>>);

    await queueSyncTask('UPDATE_DAILY_RECORD', local, {
      contexts: ['movements', 'clinical'],
      origin: 'partial_update_retry',
      syncContract: {
        expectedVersion: '2025-01-23T10:00:00.000Z',
        changedPaths: ['discharges'],
        mutationId: 'local-movement-mutation',
      },
    });

    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    await processSyncQueue();

    expect(setDoc).not.toHaveBeenCalled();
    expect(mockAuthorityCallable).not.toHaveBeenCalled();
    const [task] = await hospitalDB.syncQueue.toArray();
    expect(task.status).toBe('CONFLICT');
    expect(task.lastErrorCategory).toBe('conflict');
  });
});
