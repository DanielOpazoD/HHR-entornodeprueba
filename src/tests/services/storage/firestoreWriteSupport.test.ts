import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockRunTransaction = vi.fn();

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual('firebase/firestore');

  class MockTimestamp {
    static now = vi.fn(() => new MockTimestamp());
    toDate() {
      return new Date('2026-02-20T00:00:00.000Z');
    }
  }

  return {
    ...actual,
    collection: vi.fn((...args: unknown[]) => ({ kind: 'collection', args })),
    doc: vi.fn((...args: unknown[]) => ({ kind: 'doc', args })),
    getDoc: vi.fn(),
    runTransaction: (db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      mockRunTransaction(db, fn),
    setDoc: vi.fn(),
    Timestamp: MockTimestamp,
  };
});

const { mockCreateOperationalError, mockRecordOperationalErrorTelemetry } = vi.hoisted(() => ({
  mockCreateOperationalError: vi.fn((payload: unknown) => payload),
  mockRecordOperationalErrorTelemetry: vi.fn(),
}));

vi.mock('@/constants/firestorePaths', () => ({
  COLLECTIONS: { HOSPITALS: 'hospitals' },
  HOSPITAL_COLLECTIONS: { DELETED_RECORDS: 'deletedRecords' },
  getActiveHospitalId: vi.fn(() => 'hospital-1'),
}));

vi.mock('@/services/firebase-runtime/firestoreRuntime', () => ({
  defaultFirestoreRuntime: { db: { runtime: 'db' } },
}));

vi.mock('@/services/observability/operationalError', () => ({
  createOperationalError: (payload: unknown) => mockCreateOperationalError(payload),
}));

vi.mock('@/services/observability/operationalTelemetryOutcomeRecorder', () => ({
  recordOperationalErrorTelemetry: (
    source: unknown,
    action: unknown,
    error: unknown,
    fallback: unknown
  ) => mockRecordOperationalErrorTelemetry(source, action, error, fallback),
}));

vi.mock('@/services/storage/firestore/firestoreShared', () => ({
  getRecordDocRef: vi.fn((date: string) => ({ kind: 'recordDocRef', date })),
}));

vi.mock('@/services/storage/firestore/firestoreServiceRuntime', () => ({
  defaultFirestoreServiceRuntime: { getDb: () => ({ kind: 'db' }) },
}));

import { collection, doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
import { createMockDocSnapshot } from '@/tests/factories/firestoreSdkMocks';
import {
  asFirestoreUpdatePayload,
  createDeletedRecordRef,
  saveHistorySnapshot,
} from '@/services/storage/firestore/firestoreWriteSupport';

describe('firestoreWriteSupport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The hourly history cadence lives in localStorage; each test starts without prior copies.
    localStorage.clear();
  });

  it('saves a history snapshot when the source record exists', async () => {
    vi.mocked(getDoc).mockResolvedValueOnce(createMockDocSnapshot({ census: 'snapshot' }));

    await saveHistorySnapshot('2026-03-22');

    expect(collection).toHaveBeenCalledWith(
      { kind: 'recordDocRef', date: '2026-03-22' },
      'history'
    );
    expect(doc).toHaveBeenCalled();
    expect(setDoc).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'doc' }),
      expect.objectContaining({
        census: 'snapshot',
        snapshotTimestamp: expect.any(Timestamp),
      })
    );
  });

  it('skips missing history sources and exposes helper payload builders', async () => {
    vi.mocked(getDoc).mockResolvedValueOnce(createMockDocSnapshot(undefined, { exists: false }));

    await saveHistorySnapshot('2026-03-23');
    expect(setDoc).not.toHaveBeenCalled();

    expect(createDeletedRecordRef('2026-03-23')).toEqual(expect.objectContaining({ kind: 'doc' }));
    expect(asFirestoreUpdatePayload({ status: 'ok' })).toEqual({ status: 'ok' });
  });
});
