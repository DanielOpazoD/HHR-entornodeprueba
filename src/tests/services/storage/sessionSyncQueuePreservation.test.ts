// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { CLINICAL_DRAFTS_KEY } from '@/services/storage/indexeddb/clinicalDraftStorage';
import {
  clearSessionDailyRecords,
  RETAINED_SYNC_QUEUE_TTL_MS,
} from '@/services/session/sessionSyncQueuePreservation';
import {
  enterMemoryFallbackForTests,
  restoreIndexedDbAfterFallbackForTests,
} from '@/tests/support/indexedDbTestReset';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

const owner = 'user:hhrn_synthetic';

const archiveTask = (
  opId: string,
  ownerKey?: string,
  overrides: Partial<SyncTask> = {}
): SyncTask => ({
  type: 'ARCHIVE_CUDYR',
  key: `cudyr:${opId}`,
  payload: {
    id: opId,
    request: {
      schemaVersion: 1,
      authorityDate: '2026-01-01',
      runId: 'run-synthetic',
      evaluations: [],
    },
  },
  timestamp: 1,
  retryCount: 0,
  status: 'PROCESSING',
  opId,
  ownerKey,
  leaseOwner: 'old-worker',
  leaseUntil: 20_000,
  attemptId: 'old-attempt',
  processingStartedAt: 10_000,
  preOutboxHoldUntil: 30_000,
  ...overrides,
});

const readOwnedArchives = async (ownerKey: string) =>
  hospitalDB.syncQueue.where('[ownerKey+type]').equals([ownerKey, 'ARCHIVE_CUDYR']).toArray();

describe('individual session logout preserves ARCHIVE_CUDYR and clears read cache', () => {
  beforeEach(async () => {
    await hospitalDB.dailyRecords.clear();
    await hospitalDB.syncQueue.clear();
    await hospitalDB.auditLogs.clear();
    await hospitalDB.errorLogs.clear();
    await hospitalDB.settings.clear();
    localStorage.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await restoreIndexedDbAfterFallbackForTests();
    localStorage.clear();
  });

  it('retains owned ARCHIVE_CUDYR tasks, releases lease/hold, moves PROCESSING to PENDING and isolates other owners', async () => {
    const own = archiveTask('own', owner);
    const other = archiveTask('other', 'user:other', {
      status: 'PENDING',
      leaseOwner: undefined,
      leaseUntil: undefined,
      attemptId: undefined,
      processingStartedAt: undefined,
      preOutboxHoldUntil: undefined,
    });
    const ownId = await hospitalDB.syncQueue.add(own);
    const otherId = await hospitalDB.syncQueue.add(other);

    await clearSessionDailyRecords(owner);

    const preserved = await hospitalDB.syncQueue.get(ownId);
    expect(preserved).toMatchObject({
      payload: own.payload,
      ownerKey: owner,
      status: 'PENDING',
      nextAttemptAt: 0,
    });
    expect(typeof preserved?.retainedAt).toBe('number');
    expect(preserved?.leaseOwner).toBeUndefined();
    expect(preserved?.leaseUntil).toBeUndefined();
    expect(preserved?.attemptId).toBeUndefined();
    expect(preserved?.processingStartedAt).toBeUndefined();
    expect(preserved?.preOutboxHoldUntil).toBeUndefined();

    const visibleToNext = await readOwnedArchives('user:other');
    expect(visibleToNext).toEqual([{ ...other, id: otherId }]);
  });

  it('does not adopt unattributed work, reactivate RETIRED tasks, or overwrite FAILED status, and purges >72h expired retained archives', async () => {
    const now = Date.now();
    await hospitalDB.syncQueue.add(archiveTask('unattributed', undefined, { status: 'PENDING' }));
    await hospitalDB.syncQueue.add(archiveTask('failed-own', owner, { status: 'FAILED' }));
    await hospitalDB.syncQueue.add(archiveTask('retired-own', owner, { status: 'RETIRED' }));
    await hospitalDB.syncQueue.add(
      archiveTask('expired-other', 'user:other', {
        status: 'PENDING',
        retainedAt: now - RETAINED_SYNC_QUEUE_TTL_MS - 1_000,
      })
    );

    await clearSessionDailyRecords(owner);

    const all = await hospitalDB.syncQueue.toArray();
    expect(all.map(t => t.opId).sort()).toEqual(['failed-own', 'retired-own', 'unattributed']);
    expect(all.find(t => t.opId === 'retired-own')?.status).toBe('RETIRED');
    expect(all.find(t => t.opId === 'retired-own')?.retainedAt).toBeUndefined();
    expect(all.find(t => t.opId === 'failed-own')?.status).toBe('FAILED');
    expect(typeof all.find(t => t.opId === 'failed-own')?.retainedAt).toBe('number');
    expect(all.find(t => t.opId === 'unattributed')?.retainedAt).toBeUndefined();
    expect(await readOwnedArchives('user:next')).toEqual([]);
  });

  it('clears dailyRecords, auditLogs, errorLogs and user-scoped settings on logout while keeping non-user settings', async () => {
    await hospitalDB.dailyRecords.put(DataFactory.createMockDailyRecord('2026-01-01'));
    await hospitalDB.auditLogs.add({
      id: 'audit-logout-1',
      timestamp: '2026-01-01T10:00:00.000Z',
      userId: owner,
      action: 'PATIENT_ADMITTED',
      entityType: 'patient',
      entityId: 'R1',
      summary: 'Ingreso de prueba',
      details: { patientName: 'Paciente Sintético', rut: '12.345.678-5' },
    });
    await hospitalDB.errorLogs.add({
      id: 'err-logout-1',
      timestamp: '2026-01-01T10:00:00.000Z',
      message: 'Error sintético',
      severity: 'low',
    });
    await hospitalDB.settings.bulkPut([
      { id: CLINICAL_DRAFTS_KEY, value: { draft: 'secret' } },
      { id: 'censusEmailRecipients', value: ['a@example.invalid'] },
      { id: 'censusEmailActiveRecipientListId', value: 'list-1' },
      { id: 'theme', value: 'light' },
    ]);

    await clearSessionDailyRecords(owner);

    expect(await hospitalDB.dailyRecords.count()).toBe(0);
    expect(await hospitalDB.auditLogs.count()).toBe(0);
    expect(await hospitalDB.errorLogs.count()).toBe(0);
    expect(await hospitalDB.settings.get(CLINICAL_DRAFTS_KEY)).toBeUndefined();
    expect(await hospitalDB.settings.get('censusEmailRecipients')).toBeUndefined();
    expect(await hospitalDB.settings.get('censusEmailActiveRecipientListId')).toBeUndefined();
    expect(await hospitalDB.settings.get('theme')).toEqual({ id: 'theme', value: 'light' });
  });

  it('clears in-memory fallback patient days and settings on logout while retaining ARCHIVE_CUDYR', async () => {
    await enterMemoryFallbackForTests();
    expect(hospitalDB.dailyRecords.db).toBeUndefined();
    await hospitalDB.dailyRecords.put(DataFactory.createMockDailyRecord('2026-01-01'));
    await hospitalDB.settings.put({ id: CLINICAL_DRAFTS_KEY, value: { draft: 'secret' } });
    const id = await hospitalDB.syncQueue.add(archiveTask('own', owner));

    await clearSessionDailyRecords(owner);

    expect(await hospitalDB.dailyRecords.count()).toBe(0);
    expect(await hospitalDB.settings.get(CLINICAL_DRAFTS_KEY)).toBeUndefined();
    expect(await hospitalDB.syncQueue.get(id)).toMatchObject({
      status: 'PENDING',
      ownerKey: owner,
    });
  });
});
