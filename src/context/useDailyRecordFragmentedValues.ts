import type { PatientData } from '@/types/domain/patient';
import type { DailyRecord } from '@/types/domain/dailyRecord';

import { useLayoutEffect, useMemo, useState } from 'react';
import type {
  DailyRecordActionsContextType,
  DailyRecordContextType,
  DailyRecordSyncStateSnapshot,
  SyncStatus,
} from '@/context/dailyRecordContextContracts';
import type { CMAData, DischargeData, TransferData } from '@/types/domain/movements';
import {
  getActiveCma,
  getActiveDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';

import type { StabilityRules } from '@/hooks/useStabilityRules';
import type { DailyRecordBootstrapPhase } from '@/hooks/controllers/dailyRecordBootstrapController';
import type { DailyRecordMetaValue } from './dailyRecordProviderTree';

interface UseDailyRecordFragmentedValuesResult {
  bootstrapPhaseValue: DailyRecordBootstrapPhase;
  syncValue: {
    syncStatus: SyncStatus;
    hasSaveException?: boolean;
    lastSyncTime: Date | null;
    bootstrapPhase: DailyRecordBootstrapPhase;
  };
  bedsValue: Record<string, PatientData> | null;
  metaValue: DailyRecordMetaValue;
  recordValue: DailyRecordContextType['record'];
  movementsValue: {
    discharges: DischargeData[];
    transfers: TransferData[];
    cma: CMAData[];
  } | null;
  stabilityValue: StabilityRules | null;
  staffValue: {
    date?: string;
    nursesDayShift: string[];
    nursesNightShift: string[];
    tensDayShift: string[];
    tensNightShift: string[];
    staffingDetailsV1: NonNullable<DailyRecordContextType['record']>['staffingDetailsV1'];
    activeExtraBeds: string[];
  } | null;
  actionsValue: DailyRecordActionsContextType;
}

const EMPTY_OVERRIDES: Record<string, string> = {};
const DEFAULT_NURSES_SHIFT: string[] = ['', ''];
const DEFAULT_TENS_SHIFT: string[] = ['', '', ''];
const EMPTY_EXTRA_BEDS: string[] = [];

const createLatestDailyRecordReaders = (
  initialSyncState: DailyRecordSyncStateSnapshot,
  initialRecord: DailyRecord | null
) => {
  let latestSyncState = initialSyncState;
  let latestRecord = initialRecord;
  return {
    update: (syncState: DailyRecordSyncStateSnapshot, record: DailyRecord | null) => {
      latestSyncState = syncState;
      latestRecord = record;
    },
    readSyncState: () => latestSyncState,
    readRecord: () => latestRecord,
  };
};

export const useDailyRecordFragmentedValues = (
  value: DailyRecordContextType
): UseDailyRecordFragmentedValuesResult => {
  const bootstrapPhaseValue: DailyRecordBootstrapPhase = value?.bootstrapPhase || 'local_only';
  const syncStatus = value?.syncStatus || 'idle';
  const hasSaveException = value?.hasSaveException;
  const record = value?.record ?? null;
  const [readers] = useState(() =>
    createLatestDailyRecordReaders({ syncStatus, hasSaveException }, record)
  );
  useLayoutEffect(() => {
    readers.update({ syncStatus, hasSaveException }, record);
  }, [readers, syncStatus, hasSaveException, record]);
  const { readSyncState, readRecord } = readers;

  const syncValue = useMemo(
    () => ({
      syncStatus,
      hasSaveException,
      lastSyncTime: value?.lastSyncTime || null,
      bootstrapPhase: bootstrapPhaseValue,
    }),
    [bootstrapPhaseValue, hasSaveException, syncStatus, value?.lastSyncTime]
  );

  const bedsValue = useMemo(() => record?.beds || null, [record?.beds]);

  const hasRecord = !!record;
  const {
    discharges,
    transfers,
    cma,
    date,
    nursesDayShift,
    nursesNightShift,
    tensDayShift,
    tensNightShift,
    staffingDetailsV1,
    activeExtraBeds,
    rayenSync,
  } = record || {};
  const rayenCoverageCompletedAt = rayenSync?.coverage?.completedAt || '';
  const normalizedActiveExtraBeds =
    activeExtraBeds && activeExtraBeds.length > 0 ? activeExtraBeds : EMPTY_EXTRA_BEDS;
  const bedTypeOverrides = record?.bedTypeOverrides || EMPTY_OVERRIDES;
  const metaValue = useMemo<DailyRecordMetaValue>(
    () => ({
      date,
      rayenCoverageCompletedAt,
      activeExtraBeds: normalizedActiveExtraBeds,
      bedTypeOverrides,
    }),
    [date, rayenCoverageCompletedAt, normalizedActiveExtraBeds, bedTypeOverrides]
  );
  const movementsValue = useMemo(() => {
    if (!hasRecord) return null;
    return {
      discharges: getActiveDischarges(discharges),
      transfers: getActiveTransfers(transfers),
      cma: getActiveCma(cma),
    };
  }, [hasRecord, discharges, transfers, cma]);

  const stabilityValue = useMemo(() => value?.stabilityRules || null, [value?.stabilityRules]);

  const staffValue = useMemo(() => {
    if (!hasRecord) return null;
    return {
      date,
      nursesDayShift: nursesDayShift || DEFAULT_NURSES_SHIFT,
      nursesNightShift: nursesNightShift || DEFAULT_NURSES_SHIFT,
      tensDayShift: tensDayShift || DEFAULT_TENS_SHIFT,
      tensNightShift: tensNightShift || DEFAULT_TENS_SHIFT,
      staffingDetailsV1,
      activeExtraBeds: activeExtraBeds || EMPTY_EXTRA_BEDS,
    };
  }, [
    hasRecord,
    date,
    nursesDayShift,
    nursesNightShift,
    tensDayShift,
    tensNightShift,
    staffingDetailsV1,
    activeExtraBeds,
  ]);

  const actionsValue: DailyRecordActionsContextType = useMemo(
    () =>
      ({
        createDay: value?.createDay,
        resetDay: value?.resetDay,
        refresh: value?.refresh,
        saveAndUpdate: value?.saveAndUpdate,
        patchRecord: value?.patchRecord,
        updatePatient: value?.updatePatient,
        confirmUpcRound: value?.confirmUpcRound,
        updatePatientMultiple: value?.updatePatientMultiple,
        updateClinicalCrib: value?.updateClinicalCrib,
        updateClinicalCribMultiple: value?.updateClinicalCribMultiple,
        clearPatient: value?.clearPatient,
        clearAllBeds: value?.clearAllBeds,
        moveOrCopyPatient: value?.moveOrCopyPatient,
        toggleBlockBed: value?.toggleBlockBed,
        updateBlockedReason: value?.updateBlockedReason,
        toggleBedType: value?.toggleBedType,
        copyPatientToDate: value?.copyPatientToDate,
        readSyncState,
        readRecord,
      }) as DailyRecordActionsContextType,
    [
      value?.createDay,
      value?.resetDay,
      value?.refresh,
      value?.saveAndUpdate,
      value?.patchRecord,
      value?.updatePatient,
      value?.confirmUpcRound,
      value?.updatePatientMultiple,
      value?.updateClinicalCrib,
      value?.updateClinicalCribMultiple,
      value?.clearPatient,
      value?.clearAllBeds,
      value?.moveOrCopyPatient,
      value?.toggleBlockBed,
      value?.updateBlockedReason,
      value?.toggleBedType,
      value?.copyPatientToDate,
      readSyncState,
      readRecord,
    ]
  );

  return {
    bootstrapPhaseValue,
    syncValue,
    bedsValue,
    metaValue,
    recordValue: record,
    movementsValue,
    stabilityValue,
    staffValue,
    actionsValue,
  };
};
