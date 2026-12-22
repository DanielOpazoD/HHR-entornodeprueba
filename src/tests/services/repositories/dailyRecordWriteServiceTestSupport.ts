import { vi } from 'vitest';
import type {
  LocalRecordAdmissionCandidate,
  LocalRecordBase,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const { mockGetRecordFromIndexedDB, dailyRecordWriteLoggerWarn } = vi.hoisted(() => ({
  mockGetRecordFromIndexedDB: vi.fn(),
  dailyRecordWriteLoggerWarn: vi.fn(),
}));

vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  captureLocalRecordBase: async (date: string) => ({
    kind: 'stored',
    record: await mockGetRecordFromIndexedDB(date),
  }),
  inspectLocalRecordAdmission: async (_date: string, base: LocalRecordBase) => ({
    status: 'admitted',
    record: base.kind === 'stored' ? base.record : null,
  }),
  admitLocalRecords: vi.fn(async (candidates: readonly LocalRecordAdmissionCandidate[]) =>
    candidates.map(candidate => ({
      date: candidate.record.date,
      status: 'admitted',
      record: candidate.record,
    }))
  ),
  getRecordForDateStrict: mockGetRecordFromIndexedDB,
  saveRecord: vi.fn(),
  saveRecordStrict: vi.fn(async (record: DailyRecord) => ({
    ok: true,
    operation: 'save',
    store: 'indexeddb',
    dates: [record.date],
  })),
}));

vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => ({
  getRecordFromFirestoreDetailed: vi
    .fn()
    .mockResolvedValue({ status: 'missing', serverConfirmed: false, record: null }),
  getRecordFromFirestore: vi.fn(),
}));

vi.mock('@/services/storage/firestore/firestoreRecordWrites', () => ({
  saveRecordToFirestore: vi.fn(),
  updateRecordPartial: vi.fn(),
}));

vi.mock('@/services/storage/sync', () => ({
  ackDailyRecordSyncTask: vi.fn().mockResolvedValue(true),
  adoptAuthoritativeDailyRecordAtomically: vi.fn(async (record: DailyRecord) => ({
    status: 'adopted',
    record,
  })),
  isRetryableSyncError: vi.fn(),
  queueSyncTask: vi.fn().mockResolvedValue({
    accepted: true,
    mode: 'created',
    pendingTasks: 1,
    maxPendingTasks: 1000,
  }),
  queueDailyRecordSyncTaskWithLocalRecord: vi.fn().mockResolvedValue({
    accepted: true,
    mode: 'created',
    pendingTasks: 1,
    maxPendingTasks: 1000,
  }),
  releaseDailyRecordPreOutboxHold: vi.fn().mockResolvedValue(true),
  renewDailyRecordPreOutboxHold: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/services/repositories/repositoryConfig', () => ({
  isFirestoreEnabled: vi.fn(() => true),
}));

vi.mock('@/utils/recordInvariants', () => ({
  normalizeDailyRecordInvariants: vi.fn((record: DailyRecord) => ({ record, patches: {} })),
}));

vi.mock('@/services/repositories/helpers/validationHelper', () => ({
  validateAndSalvageRecord: vi.fn((record: DailyRecord) => record),
}));

vi.mock('@/services/repositories/PatientMasterRepository', () => ({
  PatientMasterRepository: {
    batchSyncMasterEntries: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/services/repositories/ports/repositoryAuditPort', () => ({
  logRepositoryConflictAutoMerged: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/repositories/repositoryLoggers', () => ({
  dailyRecordWriteLogger: {
    warn: (...args: unknown[]) => dailyRecordWriteLoggerWarn(...args),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
  dailyRecordWriteSupportLogger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

export { dailyRecordWriteLoggerWarn };
