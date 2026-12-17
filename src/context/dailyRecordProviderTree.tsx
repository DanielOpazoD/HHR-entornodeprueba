import { createContext, useContext, useMemo, type Context, type ReactNode } from 'react';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { useLatestRef } from '@/hooks/useLatestRef';
import type {
  DailyRecordBedActions,
  DailyRecordDayActions,
  DailyRecordPersistenceActions,
  DailyRecordContextType,
  DailyRecordSyncState,
  DailyRecordSyncStateSnapshot,
} from './dailyRecordContextContracts';
import {
  getActiveCma,
  getActiveDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';

// Undefined means no provider. Null is a valid day without a record.
const dailyContext = <T,>() => createContext<T | undefined>(undefined);
export function useRequiredDailyValue<T>(context: Context<T | undefined>, hook: string): T {
  const value = useContext(context);
  if (value === undefined) throw new Error(`${hook} must be used within a DailyRecordProvider`);
  return value;
}

export const DailyRecordRecordContext = dailyContext<DailyRecord | null>();
export const DailyRecordBedsContext = dailyContext<DailyRecord['beds'] | null>();
export const DailyRecordMovementsContext = dailyContext<Pick<
  DailyRecord,
  'discharges' | 'transfers' | 'cma'
> | null>();
export const DailyRecordSyncContext = dailyContext<DailyRecordSyncState>();
export const DailyRecordBootstrapPhaseContext =
  dailyContext<DailyRecordSyncState['bootstrapPhase']>();
export const DailyRecordStabilityContext = dailyContext<
  DailyRecordContextType['stabilityRules'] | null
>();
export const DailyRecordStaffContext = dailyContext<{
  date?: string;
  nursesDayShift: string[];
  nursesNightShift: string[];
  tensDayShift: string[];
  tensNightShift: string[];
  staffingDetailsV1?: DailyRecord['staffingDetailsV1'];
} | null>();
export const DailyRecordMetaContext = dailyContext<{
  date?: string;
  rayenCoverageCompletedAt: string;
  activeExtraBeds: string[];
  bedTypeOverrides: Record<string, string>;
}>();
export const DayActionsContext = dailyContext<DailyRecordDayActions>();
export const PersistenceActionsContext = dailyContext<DailyRecordPersistenceActions>();
export const BedActionsContext = dailyContext<DailyRecordBedActions>();
export const RecordReadersContext = dailyContext<{
  readRecord: () => DailyRecord | null;
  readSyncState: () => DailyRecordSyncStateSnapshot;
}>();

const EMPTY_OVERRIDES: Record<string, string> = {};
const DEFAULT_NURSES_SHIFT: string[] = ['', ''];
const DEFAULT_TENS_SHIFT: string[] = ['', '', ''];
const EMPTY_EXTRA_BEDS: string[] = [];

// Group commands at the provider, once per group. A new save callback should
// never invalidate every bed row or wake a consumer that only reads on demand.
export function DailyRecordProvider({
  value,
  children,
}: {
  value: DailyRecordContextType;
  children: ReactNode;
}) {
  const record = value?.record ?? null;
  const bootstrapPhase = value?.bootstrapPhase || 'local_only';
  const syncStatus = value?.syncStatus || 'idle';
  const hasSaveException = value?.hasSaveException;
  const lastSyncTime = value?.lastSyncTime || null;
  const syncValue = useMemo(
    () => ({ syncStatus, hasSaveException, lastSyncTime, bootstrapPhase }),
    [syncStatus, hasSaveException, lastSyncTime, bootstrapPhase]
  );
  // Event handlers always read the last committed render, never an abandoned one.
  const latest = useLatestRef(
    useMemo(
      () => ({ record, sync: { syncStatus, hasSaveException } }),
      [record, syncStatus, hasSaveException]
    )
  );
  const readers = useMemo(
    () => ({ readRecord: () => latest.current.record, readSyncState: () => latest.current.sync }),
    [latest]
  );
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
  const metaValue = useMemo(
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

  const staffValue = useMemo(() => {
    if (!hasRecord) return null;
    return {
      date,
      nursesDayShift: nursesDayShift || DEFAULT_NURSES_SHIFT,
      nursesNightShift: nursesNightShift || DEFAULT_NURSES_SHIFT,
      tensDayShift: tensDayShift || DEFAULT_TENS_SHIFT,
      tensNightShift: tensNightShift || DEFAULT_TENS_SHIFT,
      staffingDetailsV1,
    };
  }, [
    hasRecord,
    date,
    nursesDayShift,
    nursesNightShift,
    tensDayShift,
    tensNightShift,
    staffingDetailsV1,
  ]);

  const { createDay, resetDay, refresh } = value ?? {};
  const dayActions = useMemo(
    () => ({ createDay, resetDay, refresh }),
    [createDay, resetDay, refresh]
  );
  const { saveAndUpdate, patchRecord } = value ?? {};
  const persistence = useMemo(() => ({ saveAndUpdate, patchRecord }), [saveAndUpdate, patchRecord]);
  const {
    updatePatient,
    confirmUpcRound,
    updatePatientMultiple,
    updateClinicalCrib,
    updateClinicalCribMultiple,
    clearPatient,
    clearAllBeds,
    moveOrCopyPatient,
    toggleBlockBed,
    updateBlockedReason,
    toggleBedType,
    copyPatientToDate,
  } = value ?? {};
  const bedActions = useMemo(
    () => ({
      updatePatient,
      confirmUpcRound,
      updatePatientMultiple,
      updateClinicalCrib,
      updateClinicalCribMultiple,
      clearPatient,
      clearAllBeds,
      moveOrCopyPatient,
      toggleBlockBed,
      updateBlockedReason,
      toggleBedType,
      copyPatientToDate,
    }),
    [
      updatePatient,
      confirmUpcRound,
      updatePatientMultiple,
      updateClinicalCrib,
      updateClinicalCribMultiple,
      clearPatient,
      clearAllBeds,
      moveOrCopyPatient,
      toggleBlockBed,
      updateBlockedReason,
      toggleBedType,
      copyPatientToDate,
    ]
  );

  return (
    <RecordReadersContext value={readers}>
      <DayActionsContext value={dayActions}>
        <PersistenceActionsContext value={persistence}>
          <BedActionsContext value={bedActions}>
            <DailyRecordBootstrapPhaseContext value={bootstrapPhase}>
              <DailyRecordSyncContext value={syncValue}>
                <DailyRecordStabilityContext value={value?.stabilityRules ?? null}>
                  <DailyRecordStaffContext value={staffValue}>
                    <DailyRecordMovementsContext value={movementsValue}>
                      <DailyRecordBedsContext value={record?.beds ?? null}>
                        <DailyRecordMetaContext value={metaValue}>
                          <DailyRecordRecordContext value={record}>
                            {children}
                          </DailyRecordRecordContext>
                        </DailyRecordMetaContext>
                      </DailyRecordBedsContext>
                    </DailyRecordMovementsContext>
                  </DailyRecordStaffContext>
                </DailyRecordStabilityContext>
              </DailyRecordSyncContext>
            </DailyRecordBootstrapPhaseContext>
          </BedActionsContext>
        </PersistenceActionsContext>
      </DayActionsContext>
    </RecordReadersContext>
  );
}
