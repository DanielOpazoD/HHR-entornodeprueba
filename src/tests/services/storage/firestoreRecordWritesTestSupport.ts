import { afterEach, beforeEach, vi } from 'vitest';
import type { User } from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import * as operationalTelemetryOutcomeRecorder from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { firestoreWriteLogger } from '@/services/storage/storageLoggers';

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

const { mockEnsureUserRoleClaim, mockResolveFirebaseUserRole, mockGetCurrentUser } = vi.hoisted(
  () => ({
    mockEnsureUserRoleClaim: vi.fn(),
    mockResolveFirebaseUserRole: vi.fn(),
    mockGetCurrentUser: vi.fn(),
  })
);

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

vi.mock('@/services/auth/authClaimSyncService', () => ({
  ensureUserRoleClaim: (...args: unknown[]) => mockEnsureUserRoleClaim(...args),
}));

vi.mock('@/services/auth/authAccessResolution', () => ({
  resolveFirebaseUserRole: (...args: unknown[]) => mockResolveFirebaseUserRole(...args),
}));

beforeEach(() => {
  vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockImplementation(
    () => mockGetCurrentUser() as User | null
  );
  vi.spyOn(defaultFunctionsRuntime, 'getFunctions').mockImplementation(
    () => mockGetFunctions() as Promise<Functions>
  );
  vi.spyOn(defaultFunctionsRuntime, 'getRegionalFunctions').mockImplementation(
    () => mockGetFunctions() as Promise<Functions>
  );
  vi.spyOn(firestoreWriteLogger, 'warn').mockImplementation(firestoreWriteLoggerWarn);
  vi.spyOn(firestoreWriteLogger, 'error').mockImplementation(firestoreWriteLoggerError);
  vi.spyOn(
    operationalTelemetryOutcomeRecorder,
    'recordOperationalErrorTelemetry'
  ).mockImplementation(mockRecordTelemetry);
});

afterEach(() => {
  vi.restoreAllMocks();
});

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
