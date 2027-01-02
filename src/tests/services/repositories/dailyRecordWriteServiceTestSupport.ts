import { afterEach, beforeEach, vi } from 'vitest';
import type {
  LocalRecordAdmissionCandidate,
  LocalRecordBase,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import * as recordInvariants from '@/utils/recordInvariants';
import * as validationHelper from '@/services/repositories/helpers/validationHelper';
import { PatientMasterRepository } from '@/services/repositories/PatientMasterRepository';
import * as repositoryAuditPort from '@/services/repositories/ports/repositoryAuditPort';
import {
  dailyRecordWriteLogger,
  dailyRecordWriteSupportLogger,
} from '@/services/repositories/repositoryLoggers';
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

let supportSpies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  supportSpies = [
    vi
      .spyOn(recordInvariants, 'normalizeDailyRecordInvariants')
      .mockImplementation(record => ({ record, patches: {} })),
    vi
      .spyOn(validationHelper, 'validateAndSalvageRecord')
      .mockImplementation((record: DailyRecord) => record),
    vi.spyOn(PatientMasterRepository, 'batchSyncMasterEntries').mockResolvedValue(undefined),
    vi.spyOn(repositoryAuditPort, 'logRepositoryConflictAutoMerged').mockResolvedValue(undefined),
    vi
      .spyOn(dailyRecordWriteLogger, 'warn')
      .mockImplementation((...args: unknown[]) => dailyRecordWriteLoggerWarn(...args)),
    vi.spyOn(dailyRecordWriteLogger, 'error').mockImplementation(() => {}),
    vi.spyOn(dailyRecordWriteLogger, 'info').mockImplementation(() => {}),
    vi.spyOn(dailyRecordWriteLogger, 'debug').mockImplementation(() => {}),
    vi.spyOn(dailyRecordWriteSupportLogger, 'warn').mockImplementation(() => {}),
    vi.spyOn(dailyRecordWriteSupportLogger, 'error').mockImplementation(() => {}),
    vi.spyOn(dailyRecordWriteSupportLogger, 'info').mockImplementation(() => {}),
    vi.spyOn(dailyRecordWriteSupportLogger, 'debug').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  for (const spy of supportSpies) spy.mockRestore();
  supportSpies = [];
});

export { dailyRecordWriteLoggerWarn };
