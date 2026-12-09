import { beforeEach, describe, expect, it, vi } from 'vitest';
const { firestoreWriteLoggerWarn, firestoreWriteLoggerError } = vi.hoisted(() => ({
  firestoreWriteLoggerWarn: vi.fn(),
  firestoreWriteLoggerError: vi.fn(),
}));
const { mockDocToRecord, mockRecordTelemetry, mockGetDocFromServer, mockServerTimestampToken } =
  vi.hoisted(() => ({
    mockDocToRecord: vi.fn(),
    mockRecordTelemetry: vi.fn(),
    mockGetDocFromServer: vi.fn(),
    mockServerTimestampToken: { _sentinel: 'serverTimestamp' },
  }));
vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');

  class MockTimestamp {
    static now = vi.fn(() => new MockTimestamp());

    // Millisecond precision, like the real Timestamp.now().
    readonly seconds = Math.floor(Date.parse('2026-03-14T12:34:56.789Z') / 1000);
    readonly nanoseconds = 789_000_000;
    toDate = () => new Date('2026-03-14T12:34:56.789Z');
  }

  class MockFieldValue {
    readonly _sentinel = 'serverTimestamp';
  }

  const sentinel = Object.assign(new MockFieldValue(), mockServerTimestampToken);

  return {
    ...actual,
    collection: vi.fn(),
    doc: vi.fn(),
    FieldValue: MockFieldValue,
    getDoc: vi.fn(),
    getDocFromServer: (...args: unknown[]) => mockGetDocFromServer(...args),
    serverTimestamp: vi.fn(() => sentinel),
    setDoc: vi.fn(),
    Timestamp: MockTimestamp,
    updateDoc: vi.fn(),
  };
});
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }));
// Retries once like the real helper, so a throw inside the closure would re-run the transaction.
vi.mock('@/services/utils/networkUtils', () => ({
  withRetry: vi.fn(
    async (
      operation: () => Promise<unknown>,
      options?: { shouldRetry?: (error: unknown) => boolean }
    ) => {
      try {
        return await operation();
      } catch (error) {
        if (options?.shouldRetry && !options.shouldRetry(error)) throw error;
        return operation();
      }
    }
  ),
}));
// Real flattening and sanitizing, so the payload has the shape the transaction commits.
vi.mock('@/services/storage/firestore/firestoreShared', async () => ({
  ...(await vi.importActual('@/services/storage/firestore/firestoreShared')),
  docToRecord: mockDocToRecord,
  getRecordDocRef: vi.fn((date: string) => ({ date })),
}));
vi.mock('@/services/storage/firestore/firestoreWriteSupport', () => ({
  ConcurrencyError: class ConcurrencyError extends Error {},
  asFirestoreUpdatePayload: vi.fn((payload: Record<string, unknown>) => payload),
  assertFirestoreConcurrency: vi.fn(),
  saveHistorySnapshot: vi.fn(),
  updateRecordPartiallyAtomically: vi.fn(),
}));
vi.mock('@/services/storage/storageLoggers', () => ({
  firestoreWriteLogger: { warn: firestoreWriteLoggerWarn, error: firestoreWriteLoggerError },
}));
vi.mock('@/services/observability/operationalTelemetryOutcomeRecorder', () => ({
  recordOperationalErrorTelemetry: mockRecordTelemetry,
}));
vi.mock('@/services/auth/authAccessResolution', () => ({
  resolveFirebaseUserRole: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/services/firebase-runtime/authRuntime', () => ({
  defaultAuthRuntime: { ready: Promise.resolve(), getCurrentUser: () => null },
}));
import { serverTimestamp, Timestamp } from 'firebase/firestore';
import { updateRecordPartial } from '@/services/storage/firestore/firestoreRecordWrites';
import { updateRecordPartiallyAtomically } from '@/services/storage/firestore/firestoreWriteSupport';
import { projectFirestoreUpdate } from '@/services/storage/firestore/firestoreUpdateProjection';

const DATE = '2026-03-14';
const BASE_VERSION = '2026-03-14T10:00:00.000Z';
const COMMITTED_AT = '2026-03-14T12:34:56.789Z';

// Synthetic committed base, including a legacy rayenSync key that docToRecord drops.
const remoteBase = {
  date: DATE,
  lastUpdated: BASE_VERSION,
  beds: { R1: { patientName: 'Paciente Sintético', isUPC: false } },
  rayenSync: { at: 'old-at', by: 'old-by', runId: 'run-old', legacyImportedAt: 'legacy' },
};

const { docToRecord } = await vi.importActual<
  typeof import('@/services/storage/firestore/firestoreShared')
>('@/services/storage/firestore/firestoreShared');

const atomicCommit = vi.mocked(updateRecordPartiallyAtomically);
const confirmedOptions = { requireAtomicCas: true, returnCommittedRecord: true } as const;

const expectFallbackReported = (reason: string, path?: string) =>
  expect(mockRecordTelemetry).toHaveBeenCalledWith(
    'firestore',
    'atomic_partial_committed_record',
    expect.anything(),
    expect.objectContaining({ code: 'firestore_committed_record_unavailable' }),
    { date: DATE, context: { reason, ...(path ? { path } : {}) } }
  );

describe('updateRecordPartial committed record receipt', () => {
  let lastCommittedBase: Record<string, unknown> = remoteBase;
  let lastCommittedPayload: Record<string, unknown> = {};
  let serverCommittedTimestamp: ReturnType<typeof Timestamp.now>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockDocToRecord.mockImplementation(docToRecord);
    lastCommittedBase = remoteBase;
    lastCommittedPayload = {};
    serverCommittedTimestamp = Timestamp.now();
    // The transaction resolves with the base its committing attempt read.
    atomicCommit.mockImplementation(async (_docRef, partialData) => {
      lastCommittedBase = remoteBase;
      lastCommittedPayload = partialData as Record<string, unknown>;
      return remoteBase;
    });
    mockGetDocFromServer.mockImplementation(async () => ({
      exists: () => true,
      data: () =>
        projectFirestoreUpdate(lastCommittedBase, {
          ...lastCommittedPayload,
          lastUpdated: serverCommittedTimestamp,
        }),
    }));
  });

  it('returns the committed record, stamped with serverTimestamp() and verified from server readback', async () => {
    const receipt = await updateRecordPartial(
      DATE,
      { rayenSync: { runId: 'run-new', at: 'new-at' } } as never,
      BASE_VERSION,
      { ...confirmedOptions, historyPolicy: 'skip' }
    );

    const payload = atomicCommit.mock.calls[0][1];
    expect(serverTimestamp).toHaveBeenCalled();
    expect(payload.lastUpdated).toMatchObject(mockServerTimestampToken);
    expect(atomicCommit.mock.calls[0][5]).toEqual({ historyPolicy: 'skip' });
    const resolvedPayload = { ...payload, lastUpdated: serverCommittedTimestamp };
    expect(mockDocToRecord).toHaveBeenCalledWith(
      projectFirestoreUpdate(remoteBase, resolvedPayload),
      DATE
    );
    expect(receipt).toEqual({
      recordState: {
        lastUpdated: COMMITTED_AT,
        meta: {},
        record: docToRecord(projectFirestoreUpdate(remoteBase, resolvedPayload), DATE),
      },
    });
    expect(receipt).toMatchObject({
      recordState: {
        record: {
          lastUpdated: COMMITTED_AT,
          // The flattened rayenSync merges into the stored map: `by` survives from the base.
          rayenSync: { runId: 'run-new', at: 'new-at', by: 'old-by' },
          beds: { R1: { patientName: 'Paciente Sintético' } },
        },
      },
    });
    expect(mockRecordTelemetry).not.toHaveBeenCalled();
  });

  it('falls back without a receipt when another writer modified the server doc before readback', async () => {
    mockGetDocFromServer.mockResolvedValueOnce({
      exists: () => true,
      data: () => ({
        ...remoteBase,
        handoffNovedadesNightShift: 'Intervening remote write',
        lastUpdated: Timestamp.now(),
      }),
    });

    await expect(
      updateRecordPartial(DATE, { discharges: [] } as never, BASE_VERSION, confirmedOptions)
    ).resolves.toBeUndefined();
    expect(atomicCommit).toHaveBeenCalledOnce();
    expectFallbackReported('version_mismatch');
  });

  it('falls back without a receipt when docToRecord fails, never re-running the commit', async () => {
    mockDocToRecord.mockImplementationOnce(() => {
      throw new Error('migration failed');
    });

    await expect(
      updateRecordPartial(DATE, { discharges: [] } as never, BASE_VERSION, confirmedOptions)
    ).resolves.toBeUndefined();
    expect(atomicCommit).toHaveBeenCalledOnce();
    expectFallbackReported('conversion_failed');
  });

  it('falls back without a receipt when the payload cannot be projected', async () => {
    // Firestore would refuse a function too; the projection refuses it instead of guessing.
    await expect(
      updateRecordPartial(
        DATE,
        { handoffNovedadesDayShift: () => 'x' } as never,
        BASE_VERSION,
        confirmedOptions
      )
    ).resolves.toBeUndefined();
    expect(atomicCommit).toHaveBeenCalledOnce();
    expect(mockDocToRecord).not.toHaveBeenCalled();
    expectFallbackReported('unsupported_payload', 'handoffNovedadesDayShift');
  });

  it.each([
    ['still carries the base version', { lastUpdated: BASE_VERSION }],
    ['belongs to another day', { date: '2026-03-13' }],
  ])('falls back without a receipt when the converted record %s', async (_label, override) => {
    mockDocToRecord.mockImplementationOnce((data: Record<string, unknown>, docId: string) => ({
      ...docToRecord(data, docId),
      ...override,
    }));

    await expect(
      updateRecordPartial(DATE, { discharges: [] } as never, BASE_VERSION, confirmedOptions)
    ).resolves.toBeUndefined();
    expect(atomicCommit).toHaveBeenCalledOnce();
    expectFallbackReported('version_mismatch');
  });

  it('keeps plain local-first reclassification receipt-less', async () => {
    await expect(
      updateRecordPartial(DATE, { discharges: [], cma: [{ id: 'mov-1' }] } as never, BASE_VERSION, {
        requireAtomicCas: true,
      })
    ).resolves.toBeUndefined();
    expect(atomicCommit.mock.calls[0][5]).toEqual({ historyPolicy: undefined });
    expect(mockDocToRecord).not.toHaveBeenCalled();
    expect(mockRecordTelemetry).not.toHaveBeenCalled();
  });

  it('reconciles disjoint movement edits per item and returns the merged committed receipt', async () => {
    const discharge = (id: string, patientName: string, diagnosis: string) => ({
      id,
      bedName: 'R1',
      bedId: 'R1',
      bedType: 'Básica',
      patientName,
      rut: '11.111.111-1',
      diagnosis,
      time: '10:00',
      status: 'Vivo' as const,
    });
    const baseDischarges = [
      discharge('d1', 'Paciente Uno', 'Base 1'),
      discharge('d2', 'Paciente Dos', 'Base 2'),
    ];
    const storedAfterWriterA = {
      date: DATE,
      lastUpdated: '2026-03-14T10:01:00.000Z',
      beds: {},
      discharges: [
        discharge('d1', 'Paciente Uno', 'Editado por A'),
        discharge('d2', 'Paciente Dos', 'Base 2'),
      ],
      transfers: [],
      cma: [],
    };
    let verdict: unknown;
    let committedPayload: Record<string, unknown> | undefined;
    atomicCommit.mockImplementationOnce(
      async (_docRef, partialData, _expected, _msg, _ctx, opts) => {
        verdict = opts?.acceptsOtherVersion?.(storedAfterWriterA);
        committedPayload =
          typeof verdict === 'object' && verdict
            ? (verdict as Record<string, unknown>)
            : partialData;
        lastCommittedBase = storedAfterWriterA;
        lastCommittedPayload = committedPayload;
        return storedAfterWriterA;
      }
    );

    const receipt = await updateRecordPartial(
      DATE,
      {
        discharges: [
          discharge('d1', 'Paciente Uno', 'Base 1'),
          discharge('d2', 'Paciente Dos', 'Editado por B'),
        ],
      } as never,
      BASE_VERSION,
      {
        historyPolicy: 'skip',
        baseRecord: docToRecord(
          { date: DATE, lastUpdated: BASE_VERSION, beds: {}, discharges: baseDischarges },
          DATE
        ),
      }
    );

    expect(verdict).toEqual(
      expect.objectContaining({
        discharges: [
          expect.objectContaining({ id: 'd1', diagnosis: 'Editado por A' }),
          expect.objectContaining({ id: 'd2', diagnosis: 'Editado por B' }),
        ],
      })
    );
    expect(committedPayload?.discharges).toEqual([
      expect.objectContaining({ id: 'd1', diagnosis: 'Editado por A' }),
      expect.objectContaining({ id: 'd2', diagnosis: 'Editado por B' }),
    ]);
    expect(receipt).toMatchObject({
      recordState: {
        lastUpdated: COMMITTED_AT,
        record: {
          discharges: [
            expect.objectContaining({ id: 'd1', diagnosis: 'Editado por A' }),
            expect.objectContaining({ id: 'd2', diagnosis: 'Editado por B' }),
          ],
        },
      },
    });
  });

  it('refuses conflicting edits to the same movement ID or conflicting movement lineage', async () => {
    const provenance = (lineageId: string) => ({
      source: 'manual' as const,
      lineageId,
      classifiedAt: BASE_VERSION,
    });
    const discharge = (id: string, patientName: string, diagnosis: string, lineageId?: string) => ({
      id,
      bedName: 'R1',
      bedId: 'R1',
      bedType: 'Básica',
      patientName,
      rut: '11.111.111-1',
      diagnosis,
      time: '10:00',
      status: 'Vivo' as const,
      ...(lineageId ? { movementProvenance: provenance(lineageId) } : {}),
    });
    const baseDischarges = [
      discharge('d1', 'Paciente Uno', 'Base 1', 'lin-1'),
      discharge('d2', 'Paciente Dos', 'Base 2'),
    ];
    const baseRecord = docToRecord(
      { date: DATE, lastUpdated: BASE_VERSION, beds: {}, discharges: baseDischarges },
      DATE
    );
    const sameItemStored = {
      date: DATE,
      lastUpdated: '2026-03-14T10:01:00.000Z',
      beds: {},
      discharges: [discharge('d1', 'Paciente Uno', 'Editado por A', 'lin-1'), baseDischarges[1]],
    };
    const lineageConflictStored = {
      date: DATE,
      lastUpdated: '2026-03-14T10:01:00.000Z',
      beds: {},
      discharges: [baseDischarges[1]],
      cma: [
        {
          id: 'cma-1',
          bedName: 'CMA',
          patientName: 'Paciente Uno',
          rut: '11.111.111-1',
          age: '40',
          diagnosis: 'Base 1',
          specialty: 'Cirugía',
          interventionType: 'Cirugía Mayor Ambulatoria',
          movementProvenance: provenance('lin-1'),
        },
      ],
    };

    for (const [stored, incoming] of [
      [
        sameItemStored,
        [discharge('d1', 'Paciente Uno', 'Editado por B', 'lin-1'), baseDischarges[1]],
      ],
      [
        lineageConflictStored,
        [discharge('d-dup', 'Paciente Uno', 'Base 1', 'lin-1'), baseDischarges[1]],
      ],
    ] as const) {
      let verdict: unknown;
      atomicCommit.mockImplementationOnce(
        async (_docRef, _partial, _expected, _msg, _ctx, opts) => {
          verdict = opts?.acceptsOtherVersion?.(stored);
          return stored;
        }
      );
      await updateRecordPartial(DATE, { discharges: incoming } as never, BASE_VERSION, {
        historyPolicy: 'skip',
        baseRecord,
      });
      expect(verdict).toBe(false);
    }
  });

  it('refuses a conflicting plain-field edit even when a skewed client clock makes expectedLastUpdated newer than the server timestamp', async () => {
    const skewedExpectedVersion = '2026-03-14T10:30:00.000Z';
    const baseRecord = docToRecord(
      {
        date: DATE,
        lastUpdated: skewedExpectedVersion,
        beds: {},
        handoffNovedadesDayShift: 'Base B1',
      },
      DATE
    );
    const serverWrittenEarlierOnRealClock = {
      date: DATE,
      lastUpdated: '2026-03-14T10:00:10.000Z',
      beds: {},
      handoffNovedadesDayShift: 'Otro equipo A2',
    };
    let verdict: unknown;
    atomicCommit.mockImplementationOnce(async (_docRef, _partial, _expected, _msg, _ctx, opts) => {
      verdict = opts?.acceptsOtherVersion?.(serverWrittenEarlierOnRealClock);
      return serverWrittenEarlierOnRealClock;
    });

    await updateRecordPartial(
      DATE,
      { handoffNovedadesDayShift: 'Edición B2' } as never,
      skewedExpectedVersion,
      { historyPolicy: 'skip', baseRecord }
    );
    expect(verdict).toBe(false);
  });
});
