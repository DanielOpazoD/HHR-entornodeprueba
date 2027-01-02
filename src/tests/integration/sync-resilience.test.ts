import { captureAuthoringSession } from '@/services/session/authoringSession';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';

vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  const { createSingleAttemptFirestoreMock } =
    await import('@/tests/services/storage/singleAttemptFirestoreTransactionMock');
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

vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => ({
  getRecordFromFirestore: vi.fn(),
}));

vi.mock('@/services/storage/firestore/firestoreRecordWrites', () => ({
  saveRecordToFirestore: vi.fn(),
  updateRecordPartial: vi.fn(),
}));

vi.mock('@/services/storage/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('@/services/storage/firestore')>();
  return {
    ...actual,
    getRecordFromFirestore: vi.fn(),
    saveRecordToFirestore: vi.fn(),
    updateRecordPartial: vi.fn(),
  };
});

import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { saveRecord as saveRecordLocal } from '@/services/storage/indexeddb/indexedDbRecordService';
import { clearAllRecordsForTests } from '@/tests/support/indexedDbTestReset';
import { getRecordFromFirestore } from '@/services/storage/firestore/firestoreRecordQueries';
import { updateRecordPartial as updateRecordPartialToFirestore } from '@/services/storage/firestore/firestoreRecordWrites';
import {
  updatePartial,
  updatePartialDetailed,
} from '@/services/repositories/dailyRecordRepositoryWriteService';
import {
  setFirestoreEnabled,
  setFirestoreSyncState,
} from '@/services/repositories/repositoryConfig';

const buildPatient = (bedId: string, overrides: Partial<PatientData> = {}): PatientData => ({
  bedId,
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName: 'Paciente',
  rut: '11.111.111-1',
  age: '40a',
  pathology: 'Diagnostico',
  specialty: Specialty.MEDICINA,
  status: PatientStatus.ESTABLE,
  admissionDate: '2026-02-19',
  clinicalEpisodeId: `ep-${bedId}`,
  hasWristband: false,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
  ...overrides,
});

const buildRecord = (date: string, lastUpdated = '2026-02-19T10:00:00.000Z'): DailyRecord => ({
  date,
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated,
  nurses: ['', ''],
  nursesDayShift: ['', ''],
  nursesNightShift: ['', ''],
  tensDayShift: ['', '', ''],
  tensNightShift: ['', '', ''],
  activeExtraBeds: [],
  schemaVersion: 1,
  dateTimestamp: Date.parse(`${date}T00:00:00.000Z`),
  handoffDayChecklist: {},
  handoffNightChecklist: {},
});

describe('Online-first sync resilience integration', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await clearAllRecordsForTests();
    await hospitalDB.syncQueue.clear();
    setFirestoreEnabled(true);
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });

  afterEach(() => {
    setFirestoreEnabled(true);
    vi.restoreAllMocks();
  });

  it('blocks writes while offline without enqueueing or mutating local state', async () => {
    const date = '2026-02-19';
    const base = buildRecord(date);
    base.beds.R1 = buildPatient('R1');
    await saveRecordLocal(base);

    setFirestoreSyncState({ mode: 'local_only', reason: 'offline' });

    const result = await updatePartialDetailed(
      date,
      { 'beds.R1.pathology': 'Cambio sin red' },
      { authoringSession: captureAuthoringSession(), baseRecord: base }
    );

    expect(result).toMatchObject({ savedHere: false, state: 'not_saved', reason: 'blocked' });
    expect(vi.mocked(updateRecordPartialToFirestore)).not.toHaveBeenCalled();
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe('Diagnostico');
  });

  it('blocks permission-denied remote failures without enqueueing in syncQueue', async () => {
    const date = '2026-02-18';
    const base = buildRecord(date);
    base.beds.R1 = buildPatient('R1');
    await saveRecordLocal(base);

    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce({
      code: 'permission-denied',
      message: 'Missing or insufficient permissions',
    });

    const result = await updatePartialDetailed(
      date,
      { 'beds.R1.pathology': 'Sin permisos' },
      { authoringSession: captureAuthoringSession(), baseRecord: base }
    );

    expect(result).toMatchObject({ savedHere: false, state: 'not_saved', reason: 'blocked' });
    expect(vi.mocked(updateRecordPartialToFirestore)).toHaveBeenCalledTimes(1);
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    expect((await hospitalDB.dailyRecords.get(date))?.beds.R1.pathology).toBe('Diagnostico');
  });

  it('fails closed on concurrent same-field edits without client-side 3-way auto-merge', async () => {
    const date = '2026-02-17';

    const local = buildRecord(date);
    local.beds.R1 = buildPatient('R1', {
      pathology: 'Diagnostico local',
      bedMode: 'Cuna',
    });

    const remote = buildRecord(date, '2026-02-17T10:05:00.000Z');
    remote.beds.R1 = buildPatient('R1', {
      pathology: 'Diagnostico remoto',
      bedMode: 'Cama',
    });

    await saveRecordLocal(local);

    const conflictError = new Error('Concurrency conflict');
    conflictError.name = 'ConcurrencyError';

    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(conflictError);
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial(
        date,
        {
          'beds.R1.pathology': 'Diagnostico nuevo local',
        },
        { authoringSession: captureAuthoringSession(), baseRecord: local }
      )
    ).rejects.toThrow('Concurrency conflict');
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
  });

  it('rebases a disjoint stale-version edit once onto the fresh remote record', async () => {
    const date = '2026-02-16';
    const base = buildRecord(date, '2026-02-16T10:00:00.000Z');
    base.beds.R1 = buildPatient('R1', { pathology: 'Diagnostico base', age: '40a' });
    await saveRecordLocal(base);

    const remote = buildRecord(date, '2026-02-16T10:05:00.000Z');
    remote.beds.R1 = buildPatient('R1', { pathology: 'Diagnostico base', age: '41a' });

    const conflictError = new Error('Concurrency conflict');
    conflictError.name = 'ConcurrencyError';

    vi.mocked(updateRecordPartialToFirestore)
      .mockRejectedValueOnce(conflictError)
      .mockResolvedValueOnce({
        success: true,
        date,
        mode: 'enforced',
        authorityStatus: 'ok',
        recordState: {
          lastUpdated: '2026-02-16T10:06:00.000Z',
          meta: { revision: 3 },
          record: {
            ...remote,
            lastUpdated: '2026-02-16T10:06:00.000Z',
            beds: {
              ...remote.beds,
              R1: { ...remote.beds.R1, pathology: 'Diagnostico actualizado' },
            },
          },
        },
        violations: [],
      });
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remote);

    await expect(
      updatePartial(
        date,
        { 'beds.R1.pathology': 'Diagnostico actualizado' },
        { authoringSession: captureAuthoringSession(), baseRecord: base }
      )
    ).resolves.toBeUndefined();

    expect(vi.mocked(updateRecordPartialToFirestore)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(updateRecordPartialToFirestore).mock.calls[1]?.[2]).toBe(remote.lastUpdated);
    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    expect((await hospitalDB.dailyRecords.get(date))?.beds.R1).toMatchObject({
      pathology: 'Diagnostico actualizado',
      age: '41a',
    });
  });
});
