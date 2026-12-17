import { loadDailyRecordReadService, loadDailyRecordSyncService } from './dailyRecordReadLoaders';
import { authoredOptions, type PublicWriteOptions } from '@/services/session/authoringSession';
import { createRecoverableRuntimeLoader } from '@/services/runtime/createRecoverableRuntimeLoader';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import {
  createUnavailableDailyRecordReadResult,
  type DailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import type {
  PartialUpdateDailyRecordOptions,
  SaveDailyRecordOptions,
} from '@/services/repositories/contracts/dailyRecordCommands';

type DailyRecordReadService =
  typeof import('@/services/repositories/dailyRecordRepositoryReadService');
type DailyRecordInitializationService =
  typeof import('@/services/repositories/dailyRecordRepositoryInitializationService');
const loadDailyRecordInitializationService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRepositoryInitializationService')
);

export const loadDailyRecordWriteService = createRecoverableRuntimeLoader(
  'save-write',
  () => import('@/services/repositories/dailyRecordRepositoryWriteService')
);

const loadDailyRecordAdoptionService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordRepositoryAdoptionService')
);

const loadDailyRecordDeletionService = createCachedRuntimeLoader(
  () => import('@/services/repositories/dailyRecordDeletionService')
);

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
  return loadDailyRecordWriteService().then(service =>
    service.updatePartialDetailed(date, patch, authored)
  );
};

const saveDailyRecord = (
  record: DailyRecord,
  expectedLastUpdated?: string,
  options?: PublicWriteOptions<SaveDailyRecordOptions>
): Promise<DailyRecordWriteResult> => {
  const authored = authoredOptions<SaveDailyRecordOptions>(options ?? {});
  return loadDailyRecordWriteService().then(service =>
    service.saveDetailed(record, expectedLastUpdated, authored)
  );
};

export interface DailyRecordReadPort {
  getAvailableDates: DailyRecordReadService['getAvailableDates'];
  getMonthRecords: DailyRecordReadService['getMonthRecords'];
  getForDateWithMeta: DailyRecordReadService['getForDateWithMeta'];
  getPreviousDayWithMeta: DailyRecordReadService['getPreviousDayWithMeta'];
  getAuthoritativeForDate: DailyRecordReadService['getAuthoritativeForDate'];
  getLocalForDate: DailyRecordReadService['getLocalForDate'];
  getLocalForDateWithMeta: DailyRecordReadService['getLocalForDateWithMeta'];
  getForDate: (date: string) => Promise<DailyRecord | null>;
  initializeDay: DailyRecordInitializationService['initializeDay'];
}

export interface DailyRecordWritePort {
  updatePartial: typeof updatePartialDailyRecord;
  save: typeof saveDailyRecord;
  delete: (date: string) => Promise<void>;
}

export type DailyRecordAnalysisPort = Pick<
  DailyRecordReadPort & DailyRecordWritePort,
  'getAvailableDates' | 'getForDate' | 'getAuthoritativeForDate' | 'updatePartial'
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
  subscribeDetailed: typeof createLazySubscription;
  copyPatientToDateDetailed: DailyRecordInitializationService['copyPatientToDateDetailed'];
}

export const defaultDailyRecordReadPort: DailyRecordReadPort = {
  getAvailableDates: () =>
    loadDailyRecordReadService().then(service => service.getAvailableDates()),
  getMonthRecords: (...args) =>
    loadDailyRecordReadService().then(service => service.getMonthRecords(...args)),
  getForDate: date => loadDailyRecordReadService().then(service => service.getForDate(date)),
  getForDateWithMeta: (date, syncFromRemote = true) =>
    loadDailyRecordReadService().then(service => service.getForDateWithMeta(date, syncFromRemote)),
  getAuthoritativeForDate: date =>
    loadDailyRecordReadService().then(service => service.getAuthoritativeForDate(date)),
  getLocalForDate: date =>
    loadDailyRecordReadService().then(service => service.getLocalForDate(date)),
  getLocalForDateWithMeta: date =>
    loadDailyRecordReadService().then(service => service.getLocalForDateWithMeta(date)),
  initializeDay: (date, copyFromDate, options) =>
    loadDailyRecordInitializationService().then(service =>
      options
        ? service.initializeDay(date, copyFromDate, options)
        : service.initializeDay(date, copyFromDate)
    ),
  getPreviousDayWithMeta: date =>
    loadDailyRecordReadService().then(service => service.getPreviousDayWithMeta(date)),
};

export const defaultDailyRecordWritePort: DailyRecordWritePort = {
  updatePartial: updatePartialDailyRecord,
  save: saveDailyRecord,
  delete: date =>
    loadDailyRecordDeletionService().then(service => service.deleteDailyRecordAcrossStores(date)),
};

export const defaultDailyRecordAnalysisPort: DailyRecordAnalysisPort = {
  getAvailableDates: defaultDailyRecordReadPort.getAvailableDates,
  getForDate: defaultDailyRecordReadPort.getForDate,
  getAuthoritativeForDate: defaultDailyRecordReadPort.getAuthoritativeForDate,
  updatePartial: defaultDailyRecordWritePort.updatePartial,
};

export const defaultDailyRecordRepositoryPort: DailyRecordRepositoryPort = {
  ...defaultDailyRecordReadPort,
  ...defaultDailyRecordWritePort,
  adoptAuthoritativeRecord: (record, patch) =>
    loadDailyRecordAdoptionService().then(service =>
      service.adoptAuthoritativeRecord(record, patch)
    ),
  subscribeDetailed: createLazySubscription,
  copyPatientToDateDetailed: (...args) =>
    loadDailyRecordInitializationService().then(service =>
      service.copyPatientToDateDetailed(...args)
    ),
};
