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
    updateDoc: vi.fn(),
    collection: vi.fn((...args: unknown[]) => ({ kind: 'collection', args })),
    doc: vi.fn((...args: unknown[]) => ({ kind: 'doc', args })),
    runTransaction: (db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      mockRunTransaction(db, fn),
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

import {
  ConcurrencyError,
  updateRecordPartiallyAtomically,
} from '@/services/storage/firestore/firestoreWriteSupport';

describe('updateRecordPartiallyAtomically', () => {
  const makeTx = (snap: { exists: () => boolean; data?: () => Record<string, unknown> }) => ({
    get: vi.fn().mockResolvedValue(snap),
    set: vi.fn(),
    update: vi.fn(),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Each test starts without a recent history copy (hourly cadence lives in localStorage).
    localStorage.clear();
  });

  it('checks the base and commits the movement patch without writing client-side history', async () => {
    const tx = makeTx({
      exists: () => true,
      data: () => ({ lastUpdated: '2026-07-14T10:00:00.000Z', discharges: [] }),
    });
    mockRunTransaction.mockImplementation((_db: unknown, fn: (tx: unknown) => Promise<void>) =>
      fn(tx)
    );

    await updateRecordPartiallyAtomically(
      { kind: 'docRef' } as never,
      { discharges: [], cma: [{ id: 'cma-1' }] },
      '2026-07-14T10:00:00.000Z',
      'conflict',
      'movement reclassification'
    );

    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).toHaveBeenCalledWith(
      { kind: 'docRef' },
      { discharges: [], cma: [{ id: 'cma-1' }] }
    );
  });

  it('rejects a stale reclassification before writing either movement list', async () => {
    const tx = makeTx({
      exists: () => true,
      data: () => ({ lastUpdated: '2026-07-14T10:00:01.000Z' }),
    });
    mockRunTransaction.mockImplementation((_db: unknown, fn: (tx: unknown) => Promise<void>) =>
      fn(tx)
    );

    await expect(
      updateRecordPartiallyAtomically(
        { kind: 'docRef' } as never,
        { discharges: [], transfers: [{ id: 'transfer-1' }] },
        '2026-07-14T10:00:00.000Z',
        'conflict',
        'movement reclassification'
      )
    ).rejects.toBeInstanceOf(ConcurrencyError);

    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });

  it('never falls back to an unguarded plain update when the day is missing', async () => {
    const tx = makeTx({ exists: () => false });
    mockRunTransaction.mockImplementation((_db, fn) => fn(tx));
    const { updateDoc } = await import('firebase/firestore');
    await expect(
      updateRecordPartiallyAtomically(
        {} as never,
        { handoffNovedadesDayShift: 'texto' },
        '2026-07-14T10:00:00.000Z',
        'conflict',
        'partial update',
        { resolvePlainPatch: () => ({}) }
      )
    ).rejects.toMatchObject({ code: 'not-found' });
    expect(tx.update).not.toHaveBeenCalled();
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it('rejects a missing remote record instead of recreating it from an incomplete patch', async () => {
    const tx = makeTx({ exists: () => false });
    mockRunTransaction.mockImplementation((_db: unknown, fn: (tx: unknown) => Promise<void>) =>
      fn(tx)
    );

    await expect(
      updateRecordPartiallyAtomically(
        { kind: 'docRef' } as never,
        { discharges: [], cma: [{ id: 'cma-1' }] },
        '2026-07-14T10:00:00.000Z',
        'conflict',
        'movement reclassification'
      )
    ).rejects.toBeInstanceOf(ConcurrencyError);

    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(mockCreateOperationalError).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ reason: 'missing_remote_record' }),
      })
    );
    expect(mockRecordOperationalErrorTelemetry).toHaveBeenCalledWith(
      'firestore',
      'atomic_partial_update_concurrency',
      expect.anything(),
      expect.objectContaining({ code: 'firestore_concurrency_conflict' })
    );
  });

  it('rejects an existing record without an expected base version and records telemetry', async () => {
    const tx = makeTx({
      exists: () => true,
      data: () => ({ lastUpdated: '2026-07-14T10:00:00.000Z' }),
    });
    mockRunTransaction.mockImplementation((_db: unknown, fn: (tx: unknown) => Promise<void>) =>
      fn(tx)
    );

    await expect(
      updateRecordPartiallyAtomically(
        { kind: 'docRef' } as never,
        { discharges: [], cma: [{ id: 'cma-1' }] },
        undefined,
        'conflict',
        'movement reclassification'
      )
    ).rejects.toBeInstanceOf(ConcurrencyError);

    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(mockCreateOperationalError).toHaveBeenCalledWith(
      expect.objectContaining({
        context: expect.objectContaining({ reason: 'missing_base_version' }),
      })
    );
    expect(mockRecordOperationalErrorTelemetry).toHaveBeenCalledWith(
      'firestore',
      'atomic_partial_update_concurrency',
      expect.anything(),
      expect.objectContaining({ code: 'firestore_concurrency_conflict' })
    );
  });

  it.each([
    ['older', '2026-07-14T09:59:59.000Z'],
    ['missing', undefined],
    ['invalid', 'not-a-date'],
  ])('rejects a %s remote base version', async (_label, remoteLastUpdated) => {
    const tx = makeTx({
      exists: () => true,
      data: () => ({ lastUpdated: remoteLastUpdated }),
    });
    mockRunTransaction.mockImplementation((_db: unknown, fn: (tx: unknown) => Promise<void>) =>
      fn(tx)
    );

    await expect(
      updateRecordPartiallyAtomically(
        { kind: 'docRef' } as never,
        { transfers: [], cma: [{ id: 'cma-1' }] },
        '2026-07-14T10:00:00.000Z',
        'conflict',
        'movement reclassification'
      )
    ).rejects.toBeInstanceOf(ConcurrencyError);

    expect(tx.set).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
  });
});

describe('updateRecordPartiallyAtomically committed base', () => {
  const base = '2026-07-14T10:00:00.000Z';
  const makeTx = (data: Record<string, unknown>) => ({
    get: vi.fn().mockResolvedValue({ exists: () => true, data: () => data }),
    set: vi.fn(),
    update: vi.fn(),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('resolves with the base read by the attempt that committed, not the first one', async () => {
    const firstAttempt = makeTx({ lastUpdated: base, discharges: [{ id: 'old' }], note: 'A' });
    const committedAttempt = makeTx({ lastUpdated: base, discharges: [{ id: 'old' }], note: 'B' });
    // The SDK re-runs the callback after a contended commit and resolves with the last result.
    mockRunTransaction.mockImplementation(
      async (_db: unknown, fn: (tx: unknown) => Promise<unknown>) => {
        await fn(firstAttempt);
        return fn(committedAttempt);
      }
    );

    const committedBase = await updateRecordPartiallyAtomically(
      { kind: 'docRef' } as never,
      { discharges: [], cma: [{ id: 'old' }], lastUpdated: '2026-07-14T10:05:00.000Z' },
      base,
      'conflict',
      'movement reclassification'
    );

    expect(committedBase).toEqual({ lastUpdated: base, discharges: [{ id: 'old' }], note: 'B' });
    expect(committedAttempt.set).not.toHaveBeenCalled();
    expect(committedAttempt.update).toHaveBeenCalledOnce();
  });

  it('commits the reconciled payload returned by resolvePlainPatch when another version wins', async () => {
    const stored = {
      lastUpdated: '2026-07-14T10:01:00.000Z',
      discharges: [
        { id: 'd1', time: '10:15' },
        { id: 'd2', time: '11:00' },
      ],
    };
    const tx = makeTx(stored);
    mockRunTransaction.mockImplementation((_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
      fn(tx)
    );
    const reconciled = {
      discharges: [
        { id: 'd1', time: '10:15' },
        { id: 'd2', time: '11:30' },
      ],
      lastUpdated: '2026-07-14T10:02:00.000Z',
    };

    const committedBase = await updateRecordPartiallyAtomically(
      { kind: 'docRef' } as never,
      {
        discharges: [
          { id: 'd1', time: '10:00' },
          { id: 'd2', time: '11:30' },
        ],
        lastUpdated: '2026-07-14T10:02:00.000Z',
      },
      base,
      'conflict',
      'partial update',
      {
        historyPolicy: 'skip',
        resolvePlainPatch: () => reconciled,
      }
    );

    expect(committedBase).toEqual(stored);
    expect(tx.update).toHaveBeenCalledWith({ kind: 'docRef' }, reconciled);
  });
});
