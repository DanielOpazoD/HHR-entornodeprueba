import { authoredOptions, type PublicWriteOptions } from '@/services/session/authoringSession';
import { createRecoverableRuntimeLoader } from '@/services/runtime/createRecoverableRuntimeLoader';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { CopyPatientToDateResult } from '@/services/repositories/dailyRecordRepositoryInitializationService';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import {
  createUnavailableDailyRecordReadResult,
  type DailyRecordReadResult,
  type LocalDailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import type {
  PartialUpdateDailyRecordOptions,
  SaveDailyRecordOptions,
} from '@/services/repositories/contracts/dailyRecordCommands';

type DailyRecordReadService =
  typeof import('@/services/repositories/dailyRecordRepositoryReadService');
type DailyRecordInitializationService =
  typeof import('@/services/repositories/dailyRecordRepositoryInitializationService');
type DailyRecordWriteService =
  typeof import('@/services/repositories/dailyRecordRepositoryWriteService');
type DailyRecordAdoptionService =
  typeof import('@/services/repositories/dailyRecordRepositoryAdoptionService');
type DailyRecordDeletionService =
  typeof import('@/services/repositories/dailyRecordDeletionService');

const loadDailyRecordReadService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRepositoryReadService')
);

const loadDailyRecordInitializationService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRepositoryInitializationService')
);

export const loadDailyRecordWriteService = createRecoverableRuntimeLoader(
  'save-write',
  () => import('@/services/repositories/dailyRecordRepositoryWriteService')
);

const loadDailyRecordSyncService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRepositorySyncService')
);

const loadDailyRecordAdoptionService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRepositoryAdoptionService')
);

/** Load the read code and warm IndexedDB while credentials are checked. Each actual read still requires admission. */
export const preloadDailyRecordReadPath = () =>
  Promise.all([
    loadDailyRecordReadService().then(service => {
      void service.preloadDailyRecordRemoteReadPath().catch(() => {});
      return service;
    }),
    loadDailyRecordSyncService(),
    import('@/services/storage/indexeddb/indexedDbCore')
      .then(module => module.ensureDbReady())
      .catch(() => undefined),
  ]);

const loadDailyRecordDeletionService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordDeletionService')
);

const withReadService = <T>(
  operation: (service: DailyRecordReadService) => Promise<T> | T
): Promise<T> => loadDailyRecordReadService().then(operation);

const withInitializationService = <T>(
  operation: (service: DailyRecordInitializationService) => Promise<T> | T
): Promise<T> => loadDailyRecordInitializationService().then(operation);

const withWriteService = <T>(
  operation: (service: DailyRecordWriteService) => Promise<T> | T
): Promise<T> => loadDailyRecordWriteService().then(operation);

const withAdoptionService = <T>(
  operation: (service: DailyRecordAdoptionService) => Promise<T> | T
): Promise<T> => loadDailyRecordAdoptionService().then(operation);

const withDeletionService = <T>(
  operation: (service: DailyRecordDeletionService) => Promise<T> | T
): Promise<T> => loadDailyRecordDeletionService().then(operation);

const createLazySubscription = (
  date: string,
  callback: (result: DailyRecordReadResult) => void,
  onFailure?: (result: DailyRecordReadResult) => void
): (() => void) => {
  let active = true;
  let unsubscribe = () => {};

  void loadDailyRecordSyncService()
    .then(service => {
      if (!active) {
        return;
      }
      unsubscribe = service.subscribeDetailed(
        date,
        result => {
          if (active) callback(result);
        },
        result => {
          if (active) onFailure?.(result);
        }
      );
    })
    .catch(() => {
      if (active) onFailure?.(createUnavailableDailyRecordReadResult(date));
    });

  return () => {
    active = false;
    unsubscribe();
  };
};

const updatePartialDailyRecord = (
  date: string,
  patch: DailyRecordPatch,
  options?: PublicWriteOptions<PartialUpdateDailyRecordOptions>
): Promise<DailyRecordWriteResult> => {
  const authored = authoredOptions<PartialUpdateDailyRecordOptions>(options ?? {});
  return withWriteService(service => service.updatePartialDetailed(date, patch, authored));
};

const saveDailyRecord = (
  record: DailyRecord,
  expectedLastUpdated?: string,
  options?: PublicWriteOptions<SaveDailyRecordOptions>
): Promise<DailyRecordWriteResult> => {
  const authored = authoredOptions<SaveDailyRecordOptions>(options ?? {});
  return withWriteService(service => service.saveDetailed(record, expectedLastUpdated, authored));
};

const deleteDailyRecord = (date: string): Promise<void> =>
  withDeletionService(service => service.deleteDailyRecordAcrossStores(date));

const adoptAuthoritativeDailyRecord = (
  record: DailyRecord,
  alreadyAppliedPatch?: DailyRecordPatch
): Promise<DailyRecord> =>
  withAdoptionService(service => service.adoptAuthoritativeRecord(record, alreadyAppliedPatch));

export interface DailyRecordReadPort {
  getPreviousDay: (date: string) => Promise<DailyRecord | null>;
  getAvailableDates: () => Promise<string[]>;
  getMonthRecords: (
    year: number,
    monthZeroBased: number,
    throughDate?: string
  ) => Promise<DailyRecord[]>;
  getForDate: (date: string) => Promise<DailyRecord | null>;
  getForDateWithMeta: (date: string, syncFromRemote?: boolean) => Promise<DailyRecordReadResult>;
  /** Exact remote census used as the base for an optimistic structural CAS. */
  getAuthoritativeForDate: (date: string) => Promise<DailyRecord | null>;
  /** Exact local candidate used only to retain pending app-managed fields before structural CAS. */
  getLocalForDate: (date: string) => Promise<DailyRecord | null>;
  /** Exact local candidate plus proof that its version remains in the active outbox. */
  getLocalForDateWithMeta: (date: string) => Promise<LocalDailyRecordReadResult>;
  initializeDay: DailyRecordInitializationService['initializeDay'];
  getPreviousDayWithMeta: (date: string) => Promise<DailyRecordReadResult>;
}

export interface DailyRecordWritePort {
  updatePartial: typeof updatePartialDailyRecord;
  save: typeof saveDailyRecord;
  delete: (date: string) => Promise<void>;
}

export type DailyRecordAnalysisPort = Pick<
  DailyRecordReadPort & DailyRecordWritePort,
  'getAvailableDates' | 'getForDate' | 'updatePartial'
>;

/**
 * Canonical repository-shaped port for UI/runtime consumers that still expect a
 * single `dailyRecord` dependency instead of separate read/write/sync ports.
 */
export interface DailyRecordRepositoryPort extends DailyRecordReadPort, DailyRecordWritePort {
  /** Persist a record already confirmed by server authority without issuing another remote write. */
  adoptAuthoritativeRecord: (
    record: DailyRecord,
    alreadyAppliedPatch?: DailyRecordPatch
  ) => Promise<DailyRecord>;
  subscribeDetailed: (
    date: string,
    callback: (result: DailyRecordReadResult) => void,
    onFailure?: (result: DailyRecordReadResult) => void
  ) => () => void;
  copyPatientToDateDetailed: (
    sourceDate: string,
    sourceBedId: string,
    targetDate: string,
    targetBedId: string
  ) => Promise<CopyPatientToDateResult>;
}

export const defaultDailyRecordReadPort: DailyRecordReadPort = {
  getPreviousDay: date => withReadService(service => service.getPreviousDay(date)),
  getAvailableDates: () => withReadService(service => service.getAvailableDates()),
  getMonthRecords: (...args) => withReadService(service => service.getMonthRecords(...args)),
  getForDate: date => withReadService(service => service.getForDate(date)),
  getForDateWithMeta: (date, syncFromRemote = true) =>
    withReadService(service => service.getForDateWithMeta(date, syncFromRemote)),
  getAuthoritativeForDate: date =>
    withReadService(service => service.getAuthoritativeForDate(date)),
  getLocalForDate: date => withReadService(service => service.getLocalForDate(date)),
  getLocalForDateWithMeta: date =>
    withReadService(service => service.getLocalForDateWithMeta(date)),
  initializeDay: (date, copyFromDate, options) =>
    withInitializationService(service =>
      options
        ? service.initializeDay(date, copyFromDate, options)
        : service.initializeDay(date, copyFromDate)
    ),
  getPreviousDayWithMeta: date => withReadService(service => service.getPreviousDayWithMeta(date)),
};

export const defaultDailyRecordWritePort: DailyRecordWritePort = {
  updatePartial: updatePartialDailyRecord,
  save: saveDailyRecord,
  delete: deleteDailyRecord,
};

export const defaultDailyRecordAnalysisPort: DailyRecordAnalysisPort = {
  getAvailableDates: defaultDailyRecordReadPort.getAvailableDates,
  getForDate: defaultDailyRecordReadPort.getForDate,
  updatePartial: defaultDailyRecordWritePort.updatePartial,
};

export const defaultDailyRecordRepositoryPort: DailyRecordRepositoryPort = {
  ...defaultDailyRecordReadPort,
  ...defaultDailyRecordWritePort,
  adoptAuthoritativeRecord: adoptAuthoritativeDailyRecord,
  subscribeDetailed: (date, callback, onFailure) =>
    createLazySubscription(date, callback, onFailure),
  copyPatientToDateDetailed: (sourceDate, sourceBedId, targetDate, targetBedId) =>
    withInitializationService(service =>
      service.copyPatientToDateDetailed(sourceDate, sourceBedId, targetDate, targetBedId)
    ),
};
