/**
 * DailyRecordContext
 *
 * Fragmented context system for optimal rendering performance.
 * Each native React Context isolates a distinct update frequency so consumers
 * update in a single concurrent render commit without SyncLane bridge overhead.
 *
 * 📘 GUÍA DE ESTILO: Para elegir el hook correcto y evitar problemas de performance,
 * consulta «El registro diario» en docs/architecture.md
 */
import React, { useContext, useMemo } from 'react';
import type { DailyRecordContextType, SyncStatus } from '@/context/dailyRecordContextContracts';
import type { DailyRecordBootstrapPhase } from '@/hooks/controllers/dailyRecordBootstrapController';
import {
  DailyRecordBedsContext,
  DailyRecordBootstrapPhaseContext,
  DailyRecordDataContext,
  DailyRecordMetaContext,
  DailyRecordMovementsContext,
  DailyRecordProviderTree,
  DailyRecordRecordContext,
  DailyRecordStabilityContext,
  DailyRecordStaffContext,
  DailyRecordSyncContext,
} from '@/context/dailyRecordProviderTree';
import { useDailyRecordFragmentedValues } from '@/context/useDailyRecordFragmentedValues';

export interface DailyRecordStatusModel {
  syncStatus: SyncStatus;
  lastSyncTime: Date | null;
  bootstrapPhase: DailyRecordBootstrapPhase;
  isInitialRemoteHydrationPending: boolean;
  isSaving: boolean;
  hasError: boolean;
  isIdle: boolean;
  isSaved: boolean;
}

export const buildDailyRecordStatusModel = ({
  syncStatus,
  lastSyncTime,
  bootstrapPhase,
}: {
  syncStatus: SyncStatus;
  lastSyncTime: Date | null;
  bootstrapPhase: DailyRecordBootstrapPhase;
}): DailyRecordStatusModel => ({
  syncStatus,
  lastSyncTime,
  bootstrapPhase,
  isInitialRemoteHydrationPending: bootstrapPhase === 'remote_record_bootstrapping',
  isSaving: syncStatus === 'saving',
  hasError: syncStatus === 'error',
  isIdle: syncStatus === 'idle',
  isSaved: syncStatus === 'saved',
});

const EMPTY_OVERRIDES: Record<string, string> = {};

/**
 * Provides fragmented DailyRecord contexts for optimal performance.
 *
 * Splits the monolithic DailyRecordContext into specialized contexts to prevent
 * unnecessary re-renders when unrelated state changes.
 */
export const DailyRecordProvider: React.FC<{
  value: DailyRecordContextType;
  children: React.ReactNode;
}> = ({ value, children }) => {
  const {
    bootstrapPhaseValue,
    syncValue,
    bedsValue,
    metaValue,
    recordValue,
    movementsValue,
    stabilityValue,
    staffValue,
    dataValue,
    actionsValue,
  } = useDailyRecordFragmentedValues(value);

  return (
    <DailyRecordProviderTree
      actionsValue={actionsValue}
      bootstrapPhaseValue={bootstrapPhaseValue}
      syncValue={syncValue}
      stabilityValue={stabilityValue}
      staffValue={staffValue}
      movementsValue={movementsValue}
      bedsValue={bedsValue}
      metaValue={metaValue}
      recordValue={recordValue}
      dataValue={dataValue}
    >
      {children}
    </DailyRecordProviderTree>
  );
};

// 2. Optimized Granular Hooks

/**
 * Access only the current DailyRecord without subscribing to syncStatus,
 * lastSyncTime, bootstrapPhase, inventory, or stabilityRules ticks.
 */
export const useDailyRecordRecord = () => {
  const context = useContext(DailyRecordRecordContext);
  if (context === undefined) {
    throw new Error('useDailyRecordRecord must be used within a DailyRecordProvider');
  }
  return context;
};

export const useOptionalDailyRecordRecord = () => useContext(DailyRecordRecordContext);

/**
 * Access only the full reactive data.
 * Re-renders when ANY part of the record or sync status changes.
 */
export const useDailyRecordData = () => {
  const context = useContext(DailyRecordDataContext);
  if (context === undefined) {
    throw new Error('useDailyRecordData must be used within a DailyRecordProvider');
  }
  return context;
};

/**
 * Access only the beds data.
 * Re-renders only when record.beds changes.
 */
export const useDailyRecordBeds = () => {
  const context = useContext(DailyRecordBedsContext);
  if (context === undefined) {
    throw new Error('useDailyRecordBeds must be used within a DailyRecordProvider');
  }
  return context;
};

/**
 * Optional beds reader for host boundaries that may be rendered outside DailyRecordProvider in
 * isolated tests. Returns `undefined` when no provider is mounted.
 */
export const useOptionalDailyRecordBeds = () => useContext(DailyRecordBedsContext);

/**
 * Access stable day metadata (date, Rayen coverage completion timestamp, active extra beds,
 * and bed type overrides).
 * Avoids re-rendering on bed edits, sync status ticks, staff edits, or movement updates.
 */
export const useDailyRecordMeta = () => {
  const context = useContext(DailyRecordMetaContext);
  if (context === undefined) {
    throw new Error('useDailyRecordMeta must be used within a DailyRecordProvider');
  }
  return context;
};

/**
 * Access only movement data (discharges, transfers, cma).
 */
export const useDailyRecordMovements = () => {
  const context = useContext(DailyRecordMovementsContext);
  if (context === undefined) {
    throw new Error('useDailyRecordMovements must be used within a DailyRecordProvider');
  }
  return context;
};

/**
 * Access only sync status.
 */
export const useDailyRecordSync = () => {
  const context = useContext(DailyRecordSyncContext);
  if (context === undefined) {
    throw new Error('useDailyRecordSync must be used within a DailyRecordProvider');
  }
  return context;
};

/**
 * Access only bootstrapPhase without subscribing to saving/saved sync ticks or lastSyncTime.
 */
export const useDailyRecordBootstrapPhase = () => {
  const context = useContext(DailyRecordBootstrapPhaseContext);
  if (context === undefined) {
    throw new Error('useDailyRecordBootstrapPhase must be used within a DailyRecordProvider');
  }
  return context;
};

/**
 * Access sync UI state (status badges, watchers, indicators).
 * Alias intentionally explicit for presentation-layer consumers.
 */
export const useDailyRecordStatus = () => {
  const { syncStatus, lastSyncTime, bootstrapPhase } = useDailyRecordSync();
  return useMemo(
    () =>
      buildDailyRecordStatusModel({
        syncStatus,
        lastSyncTime,
        bootstrapPhase,
      }),
    [syncStatus, lastSyncTime, bootstrapPhase]
  );
};

/**
 * Access stability rules.
 */
export const useDailyRecordStability = () => {
  const context = useContext(DailyRecordStabilityContext);
  if (context === undefined) {
    throw new Error('useDailyRecordStability must be used within a DailyRecordProvider');
  }
  return context;
};

/**
 * Access staff data.
 */
export const useDailyRecordStaff = () => {
  const context = useContext(DailyRecordStaffContext);
  if (context === undefined) {
    throw new Error('useDailyRecordStaff must be used within a DailyRecordProvider');
  }
  return context;
};

/**
 * Access bed type overrides from the shared day metadata slice.
 */
export const useDailyRecordOverrides = () => {
  const context = useContext(DailyRecordMetaContext);
  if (context === undefined) {
    throw new Error('useDailyRecordOverrides must be used within a DailyRecordProvider');
  }
  return context.bedTypeOverrides || EMPTY_OVERRIDES;
};

export {
  useDailyRecordBedActions,
  useDailyRecordDayActions,
  useDailyRecordPersistenceActions,
  useDailyRecordSyncStateReader,
} from '@/context/useDailyRecordScopedActions';
