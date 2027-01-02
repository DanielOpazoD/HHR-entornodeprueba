import type { LocalRecordAdmissionCandidate } from '@/services/storage/indexeddb/indexedDbRecordService';
vi.unmock('@/services/repositories/dailyRecordRepositoryReadService');
vi.unmock('@/services/repositories/dailyRecordRepositoryWriteService');
vi.unmock('@/services/repositories/dailyRecordRepositoryInitializationService');
vi.unmock('@/services/repositories/dailyRecordRepositorySyncService');

import { afterEach, beforeEach, vi } from 'vitest';
import * as errorServiceModule from '@/services/utils/errorService';
import {
  copyPatientToDate,
  copyPatientToDateDetailed,
  initializeDay,
  initializeDayDetailed,
} from '@/services/repositories/dailyRecordRepositoryInitializationService';
import { deleteDailyRecordAcrossStores as deleteDay } from '@/services/repositories/dailyRecordDeletionService';
import { isFirestoreEnabled, setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { save, updatePartial } from '@/services/repositories/dailyRecordRepositoryWriteService';
import {
  getAvailableDates,
  getForDate,
  getForDateWithMeta,
  getPreviousDayWithMeta,
} from '@/services/repositories/dailyRecordRepositoryReadService';
import { CatalogRepository } from '@/services/repositories/CatalogRepository';
import * as idbRecordService from '@/services/storage/indexeddb/indexedDbRecordService';
import * as firestoreService from '@/services/storage/firestore';
import type { CudyrScore } from '@/types/domain/cudyr';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';

const { indexedDbFacadeMock, firestoreMock, logErrorMock } = vi.hoisted(() => ({
  indexedDbFacadeMock: {
    getRecordForDateStrict: vi.fn().mockResolvedValue(null),
    getPreviousDayRecord: vi.fn().mockResolvedValue(null),
    saveRecord: vi.fn(),
    saveRecordStrict: vi.fn(),
    deleteRecord: vi.fn(),
    deleteRecordStrict: vi.fn(),
    getAllRecords: vi.fn().mockResolvedValue([]),
    getAllDates: vi.fn().mockResolvedValue([]),
    getRecordsRange: vi.fn().mockResolvedValue([]),
    getRecordsForMonth: vi.fn().mockResolvedValue([]),
    saveCatalog: vi.fn(),
    getCatalog: vi.fn().mockResolvedValue([]),
    getCatalogValues: vi.fn().mockResolvedValue([]),
    saveCatalogValues: vi.fn(),
    cacheCatalogValues: vi.fn(),
  },
  firestoreMock: {
    saveRecordToFirestore: vi.fn(),
    subscribeToRecord: vi.fn(() => () => {}),
    deleteRecordFromFirestore: vi.fn(),
    updateRecordPartial: vi.fn(),
    getRecordFromFirestore: vi.fn(),
    getRecordFromFirestoreDetailed: vi.fn(),
    getAvailableDatesFromFirestore: vi.fn().mockResolvedValue([]),
    getPreviousRecordDateFromFirestore: vi.fn().mockResolvedValue(null),
    saveNurseCatalogToFirestore: vi.fn(),
    saveTensCatalogToFirestore: vi.fn(),
    getNurseCatalogFromFirestore: vi.fn().mockResolvedValue([]),
    getTensCatalogFromFirestore: vi.fn().mockResolvedValue([]),
    getProfessionalsCatalogFromFirestore: vi.fn().mockResolvedValue([]),
    saveProfessionalsCatalogToFirestore: vi.fn(),
    subscribeToNurseCatalog: vi.fn(() => () => {}),
    subscribeToTensCatalog: vi.fn(() => () => {}),
    subscribeToProfessionalsCatalog: vi.fn(() => () => {}),
    moveRecordToTrash: vi.fn().mockResolvedValue(undefined),
  },
  logErrorMock: vi.fn(),
}));

let logErrorSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  logErrorSpy = vi.spyOn(errorServiceModule, 'logError').mockImplementation(logErrorMock);
});
afterEach(() => {
  logErrorSpy?.mockRestore();
});

export { firestoreMock, indexedDbFacadeMock, logErrorMock };

vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  getRecordForDateStrict: indexedDbFacadeMock.getRecordForDateStrict,
  captureLocalRecordBase: async (date: string) => ({
    kind: 'stored',
    record: await indexedDbFacadeMock.getRecordForDateStrict(date),
  }),
  inspectLocalRecordAdmission: async (date: string) => ({
    status: 'admitted',
    record: await indexedDbFacadeMock.getRecordForDateStrict(date),
  }),
  admitLocalRecords: vi.fn(async (candidates: readonly LocalRecordAdmissionCandidate[]) =>
    Promise.all(
      candidates.map(async candidate => ({
        date: candidate.record.date,
        status: 'admitted',
        record:
          candidate.serverConfirmed === false &&
          candidate.expectedBase?.kind === 'stored' &&
          candidate.expectedBase.record
            ? candidate.expectedBase.record
            : candidate.record,
      }))
    )
  ),
  getPreviousDayRecord: indexedDbFacadeMock.getPreviousDayRecord,
  saveRecord: indexedDbFacadeMock.saveRecord,
  saveRecordStrict: indexedDbFacadeMock.saveRecordStrict,
  deleteRecord: indexedDbFacadeMock.deleteRecord,
  deleteRecordStrict: indexedDbFacadeMock.deleteRecordStrict,
  getAllRecords: indexedDbFacadeMock.getAllRecords,
  getAllDates: indexedDbFacadeMock.getAllDates,
  getRecordsRange: indexedDbFacadeMock.getRecordsRange,
  getRecordsForMonth: indexedDbFacadeMock.getRecordsForMonth,
  visitRecordsForMonth: async (
    year: number,
    month: number,
    visit: (record: unknown) => void,
    throughDate?: string
  ) => {
    const records = await indexedDbFacadeMock.getRecordsForMonth(year, month, throughDate);
    records.forEach(visit);
  },
}));
vi.mock('@/services/storage/indexeddb/indexedDbCatalogService', () => ({
  saveCatalog: indexedDbFacadeMock.saveCatalog,
  getCatalog: indexedDbFacadeMock.getCatalog,
  getCatalogValues: indexedDbFacadeMock.getCatalogValues,
  saveCatalogValues: indexedDbFacadeMock.saveCatalogValues,
  cacheCatalogValues: indexedDbFacadeMock.cacheCatalogValues,
}));
vi.mock('@/services/storage/firestore/firestoreServerDocumentRead', () => ({
  readFirestoreDocumentFromServer: async () => null,
}));
vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => ({
  getRecordFromFirestore: firestoreMock.getRecordFromFirestore,
  getRecordFromFirestoreDetailed: firestoreMock.getRecordFromFirestoreDetailed,
  getAvailableDatesFromFirestore: firestoreMock.getAvailableDatesFromFirestore,
  getPreviousRecordDateFromFirestore: firestoreMock.getPreviousRecordDateFromFirestore,
  subscribeToRecord: firestoreMock.subscribeToRecord,
}));
vi.mock('@/services/storage/firestore/firestoreRecordWrites', () => ({
  saveRecordToFirestore: firestoreMock.saveRecordToFirestore,
  updateRecordPartial: firestoreMock.updateRecordPartial,
  deleteRecordFromFirestore: firestoreMock.deleteRecordFromFirestore,
  moveRecordToTrash: firestoreMock.moveRecordToTrash,
}));
vi.mock('@/services/storage/firestore', () => firestoreMock);
vi.mock('@/services/storage/sync', () => ({
  ackDailyRecordSyncTask: vi.fn().mockResolvedValue(true),
  isRetryableSyncError: vi.fn(() => false),
  queueSyncTask: vi.fn().mockResolvedValue({
    accepted: true,
    mode: 'created',
    pendingTasks: 1,
    maxPendingTasks: 1000,
  }),
  queueDailyRecordSyncTaskWithLocalRecord: vi.fn(async (record: DailyRecord) => {
    await indexedDbFacadeMock.saveRecordStrict(record);
    return {
      accepted: true,
      mode: 'created',
      pendingTasks: 1,
      maxPendingTasks: 1000,
    };
  }),
  releaseDailyRecordPreOutboxHold: vi.fn().mockResolvedValue(true),
  renewDailyRecordPreOutboxHold: vi.fn().mockResolvedValue(true),
}));

export const Repository = {
  copyPatientToDate,
  copyPatientToDateDetailed,
  deleteDay,
  getAvailableDates,
  getForDate,
  getForDateWithMeta,
  getPreviousDayWithMeta,
  initializeDay,
  initializeDayDetailed,
  isFirestoreEnabled,
  save,
  setFirestoreEnabled,
  updatePartial,
  CatalogRepository,
};

export const mockDate = '2025-01-01';

export const buildCudyr = (overrides: Partial<CudyrScore> = {}): CudyrScore => ({
  changeClothes: 0,
  mobilization: 0,
  feeding: 0,
  elimination: 0,
  psychosocial: 0,
  surveillance: 0,
  vitalSigns: 0,
  fluidBalance: 0,
  oxygenTherapy: 0,
  airway: 0,
  proInterventions: 0,
  skinCare: 0,
  pharmacology: 0,
  invasiveElements: 0,
  ...overrides,
});

export const buildPatient = (overrides: Partial<PatientData> = {}): PatientData => ({
  bedId: 'R1',
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName: '',
  rut: '',
  age: '',
  pathology: '',
  specialty: Specialty.MEDICINA,
  status: PatientStatus.ESTABLE,
  admissionDate: '',
  hasWristband: false,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
  ...overrides,
});

export const mockRecord: DailyRecord = {
  date: mockDate,
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: `${mockDate}T00:00:00.000Z`,
  nurses: ['', ''],
  nursesDayShift: ['', ''],
  nursesNightShift: ['', ''],
  tensDayShift: ['', '', ''],
  tensNightShift: ['', '', ''],
  activeExtraBeds: [],
  handoffDayChecklist: {},
  handoffNightChecklist: {},
  handoffNightReceives: [],
  handoffNovedadesDayShift: '',
  handoffNovedadesNightShift: '',
  medicalHandoffNovedades: '',
  schemaVersion: 1,
};

export const resetDailyRecordRepositoryLifecycleState = () => {
  vi.clearAllMocks();
  vi.mocked(idbRecordService.getRecordForDateStrict).mockReset();
  vi.mocked(idbRecordService.getPreviousDayRecord).mockReset();
  vi.mocked(idbRecordService.saveRecord).mockReset();
  vi.mocked(indexedDbFacadeMock.saveRecordStrict).mockReset();
  vi.mocked(indexedDbFacadeMock.deleteRecordStrict).mockReset();
  vi.mocked(firestoreService.getRecordFromFirestore).mockReset();
  vi.mocked(firestoreService.saveRecordToFirestore).mockReset();
  vi.mocked(firestoreService.updateRecordPartial).mockReset();

  Repository.setFirestoreEnabled(true);
  vi.mocked(idbRecordService.getRecordForDateStrict).mockResolvedValue(null);
  vi.mocked(indexedDbFacadeMock.saveRecordStrict).mockImplementation(async record => {
    await indexedDbFacadeMock.saveRecord(record);
    return {
      ok: true,
      operation: 'save',
      store: 'indexeddb',
      dates: [record.date],
    };
  });
  vi.mocked(indexedDbFacadeMock.deleteRecordStrict).mockImplementation(async date => {
    await indexedDbFacadeMock.deleteRecord(date);
    return {
      ok: true,
      operation: 'delete',
      store: 'indexeddb',
      dates: [date],
    };
  });
  vi.mocked(firestoreService.getRecordFromFirestore).mockResolvedValue(null);
  vi.mocked(firestoreService.getRecordFromFirestoreDetailed).mockImplementation(
    async (date: string) => {
      try {
        const record = await vi.mocked(firestoreService.getRecordFromFirestore)(date);
        return {
          serverConfirmed: true,
          status: record ? 'resolved' : 'missing',
          record,
        };
      } catch (error) {
        return {
          serverConfirmed: false,
          status: 'failed',
          record: null,
          error,
        };
      }
    }
  );
};
