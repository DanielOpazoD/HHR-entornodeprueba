import { vi } from 'vitest';

const {
  firestoreWriteLoggerWarn,
  firestoreWriteLoggerError,
  mockRecordTelemetry,
  mockServerTimestampToken,
} = vi.hoisted(() => ({
  firestoreWriteLoggerWarn: vi.fn(),
  firestoreWriteLoggerError: vi.fn(),
  mockRecordTelemetry: vi.fn(),
  mockServerTimestampToken: { _sentinel: 'serverTimestamp' },
}));

const { mockEnsureUserRoleClaim, mockResolveFirebaseUserRole, mockGetCurrentUser, mockAuthReady } =
  vi.hoisted(() => ({
    mockEnsureUserRoleClaim: vi.fn(),
    mockResolveFirebaseUserRole: vi.fn(),
    mockGetCurrentUser: vi.fn(),
    mockAuthReady: Promise.resolve(),
  }));

const { mockHttpsCallable, mockCallable, mockGetFunctions } = vi.hoisted(() => ({
  mockHttpsCallable: vi.fn(),
  mockCallable: vi.fn(),
  mockGetFunctions: vi.fn().mockResolvedValue({ name: 'functions-runtime' }),
}));

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');

  class MockTimestamp {
    static now = vi.fn(() => new MockTimestamp());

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
    deleteDoc: vi.fn(),
    doc: vi.fn(),
    FieldValue: MockFieldValue,
    getDoc: vi.fn(),
    getDocFromServer: vi.fn(),
    serverTimestamp: vi.fn(() => sentinel),
    setDoc: vi.fn(),
    Timestamp: MockTimestamp,
    updateDoc: vi.fn(),
  };
});

vi.mock('firebase/functions', () => ({
  httpsCallable: (...args: unknown[]) => mockHttpsCallable(...args),
}));

vi.mock('@/services/utils/networkUtils', () => ({
  withRetry: vi.fn((operation: () => Promise<unknown> | unknown) => operation()),
}));

vi.mock('@/services/storage/firestore/firestoreShared', () => ({
  docToRecord: vi.fn(),
  flattenObject: vi.fn((value: Record<string, unknown>) => value),
  getRecordDocRef: vi.fn((date: string) => ({ date })),
  sanitizeForFirestore: vi.fn((value: unknown) => value),
}));

vi.mock('@/services/storage/firestore/firestoreWriteSupport', async () => ({
  ConcurrencyError: (await import('@/services/storage/syncErrorCatalog')).ConcurrencyError,
  createDeletedRecordRef: vi.fn((date: string) => ({ trashRef: date })),
  updateRecordPartiallyAtomically: vi.fn(),
}));

vi.mock('@/services/storage/storageLoggers', () => ({
  firestoreWriteLogger: {
    warn: firestoreWriteLoggerWarn,
    error: firestoreWriteLoggerError,
  },
}));

vi.mock('@/services/observability/operationalTelemetryOutcomeRecorder', () => ({
  recordOperationalErrorTelemetry: mockRecordTelemetry,
}));

vi.mock('@/services/auth/authClaimSyncService', () => ({
  ensureUserRoleClaim: (...args: unknown[]) => mockEnsureUserRoleClaim(...args),
}));

vi.mock('@/services/auth/authAccessResolution', () => ({
  resolveFirebaseUserRole: (...args: unknown[]) => mockResolveFirebaseUserRole(...args),
}));

vi.mock('@/services/firebase-runtime/authRuntime', () => ({
  defaultAuthRuntime: {
    ready: mockAuthReady,
    getCurrentUser: () => mockGetCurrentUser(),
  },
}));

vi.mock('@/services/firebase-runtime/functionsRuntime', () => ({
  defaultFunctionsRuntime: {
    getFunctions: () => mockGetFunctions(),
    getRegionalFunctions: () => mockGetFunctions(),
  },
}));

const occupiedSnapshot = () => ({
  exists: () => true,
  data: () => ({
    beds: {
      R4: {
        bedId: 'R4',
        clinicalEpisodeId: 'synthetic-episode-A',
        patientName: 'Paciente A Sintético',
        rut: '99.999.999-9',
        documentType: 'RUT',
      },
    },
  }),
});

export {
  firestoreWriteLoggerWarn,
  firestoreWriteLoggerError,
  mockRecordTelemetry,
  mockServerTimestampToken,
  mockEnsureUserRoleClaim,
  mockResolveFirebaseUserRole,
  mockGetCurrentUser,
  mockHttpsCallable,
  mockCallable,
  mockGetFunctions,
  occupiedSnapshot,
};
