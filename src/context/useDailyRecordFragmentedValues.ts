import type { PatientData } from '@/types/domain/patient';

import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type {
  DailyRecordActionsContextType,
  DailyRecordContextType,
  DailyRecordDataContextType,
  InventoryStats,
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
  dataValue: DailyRecordDataContextType;
  actionsValue: DailyRecordActionsContextType;
}

const DEFAULT_INVENTORY: InventoryStats = {
  occupiedCount: 0,
  blockedCount: 0,
  availableCount: 0,
  occupancyRate: 0,
  occupiedBeds: [],
  freeBeds: [],
  blockedBeds: [],
  isFull: false,
};

const DEFAULT_LOCKED_STABILITY: StabilityRules = {
  isDateLocked: true,
  isDayShiftLocked: true,
  isNightShiftLocked: true,
  canEditField: () => false,
  canPerformActions: false,
};

const EMPTY_OVERRIDES: Record<string, string> = {};
const DEFAULT_NURSES_SHIFT: string[] = ['', ''];
const DEFAULT_TENS_SHIFT: string[] = ['', '', ''];
const EMPTY_EXTRA_BEDS: string[] = [];

export const useDailyRecordFragmentedValues = (
  value: DailyRecordContextType
): UseDailyRecordFragmentedValuesResult => {
  const bootstrapPhaseValue: DailyRecordBootstrapPhase = value?.bootstrapPhase || 'local_only';
  const syncStatus = value?.syncStatus || 'idle';
  const hasSaveException = value?.hasSaveException;
  const syncStateRef = useRef({ syncStatus, hasSaveException });
  useLayoutEffect(() => {
    syncStateRef.current = { syncStatus, hasSaveException };
  }, [syncStatus, hasSaveException]);
  const readSyncState = useCallback(() => syncStateRef.current, []);

  const syncValue = useMemo(
    () => ({
      syncStatus,
      hasSaveException,
      lastSyncTime: value?.lastSyncTime || null,
      bootstrapPhase: bootstrapPhaseValue,
    }),
    [bootstrapPhaseValue, hasSaveException, syncStatus, value?.lastSyncTime]
  );

  const bedsValue = useMemo(() => value?.record?.beds || null, [value?.record?.beds]);

  const record = value?.record;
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

  const dataValue: DailyRecordDataContextType = useMemo(
    () => ({
      record: value?.record || null,
      syncStatus: value?.syncStatus || 'idle',
      lastSyncTime: value?.lastSyncTime || null,
      bootstrapPhase: value?.bootstrapPhase || 'local_only',
      inventory: value?.inventory ?? DEFAULT_INVENTORY,
      stabilityRules: value?.stabilityRules ?? DEFAULT_LOCKED_STABILITY,
    }),
    [
      value?.record,
      value?.syncStatus,
      value?.lastSyncTime,
      value?.bootstrapPhase,
      value?.inventory,
      value?.stabilityRules,
    ]
  );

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
    ]
  );

  return {
    bootstrapPhaseValue,
    syncValue,
    bedsValue,
    metaValue,
    recordValue: record || null,
    movementsValue,
    stabilityValue,
    staffValue,
    dataValue,
    actionsValue,
  };
};
