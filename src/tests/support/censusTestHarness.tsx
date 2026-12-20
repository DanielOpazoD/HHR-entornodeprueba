import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { vi } from 'vitest';
import { CensusProvider, type CensusContextType } from '@/context/CensusContext';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import type {
  DailyRecordContextType,
  DailyRecordMovementActions,
} from '@/context/dailyRecordContextContracts';
import {
  RepositoryProvider,
  createRepositoryContainer,
  type IRepositoryContainer,
} from '@/context/RepositoryContext';
import { TableConfigContext, type TableConfigContextType } from '@/context/TableConfigContext';
import { UIContext, UIProvider, type UIContextType } from '@/context/UIContext';
import {
  CensusActionCommandsContext,
  CensusActionStateContext,
} from '@/features/census/context/censusActionContexts';
import {
  CensusMovementActionsContext,
  CensusMovementActionsProvider,
} from '@/features/census/context/CensusMovementActionsContext';
import type {
  CensusActionCommandsContextType,
  CensusActionStateContextType,
} from '@/features/census/types/censusActionContextTypes';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import { getDefaultConfig } from '@/services/storage/tableConfigService';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createTestQueryClient } from '@/tests/utils/queryClientTestUtils';
import type { DailyRecord } from '@/types/domain/dailyRecord';

export const createCensusTestStabilityRules = (
  overrides: Partial<StabilityRules> = {}
): StabilityRules => ({
  isDateLocked: false,
  isDayShiftLocked: false,
  isNightShiftLocked: false,
  canEditField: () => true,
  canPerformActions: true,
  ...overrides,
});

export const createCensusTestUIValue = (overrides: Partial<UIContextType> = {}): UIContextType => ({
  notify: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
  dismissAll: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
  alert: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});

export const createCensusTestTableConfigValue = (
  overrides: Partial<TableConfigContextType> = {}
): TableConfigContextType => ({
  config: getDefaultConfig(),
  isLoading: false,
  isEditMode: false,
  setEditMode: vi.fn(),
  updateColumnWidth: vi.fn(),
  updatePageMargin: vi.fn(),
  resetToDefaults: vi.fn(),
  exportConfig: vi.fn(),
  importConfig: vi.fn(),
  ...overrides,
});

export const createCensusTestDailyRecordValue = (
  options: {
    date?: string;
    record?: DailyRecord | null;
    recordOverrides?: Partial<DailyRecord>;
    beds?: DailyRecord['beds'];
    discharges?: DailyRecord['discharges'];
    transfers?: DailyRecord['transfers'];
    cma?: DailyRecord['cma'];
    activeExtraBeds?: string[];
    stabilityRules?: Partial<StabilityRules>;
    overrides?: Partial<DailyRecordContextType>;
  } = {}
): DailyRecordContextType => {
  const date = options.date ?? options.record?.date ?? '2026-03-10';
  const hasExplicitRecord = Object.hasOwn(options, 'record');
  const defaultRecord = DataFactory.createMockDailyRecord(date, {
    beds: options.beds ?? {},
    discharges: options.discharges ?? [],
    transfers: options.transfers ?? [],
    cma: options.cma ?? [],
    activeExtraBeds: options.activeExtraBeds ?? [],
    ...options.recordOverrides,
  });
  const record = hasExplicitRecord ? (options.record ?? null) : defaultRecord;

  return {
    record,
    syncStatus: 'idle',
    lastSyncTime: null,
    bootstrapPhase: record ? 'record_ready' : 'confirmed_empty',
    stabilityRules: createCensusTestStabilityRules(options.stabilityRules),
    createDay: vi.fn().mockResolvedValue(true),
    resetDay: vi.fn().mockResolvedValue(undefined),
    refresh: vi.fn(),
    saveAndUpdate: vi.fn().mockResolvedValue(undefined),
    patchRecord: vi.fn().mockResolvedValue(undefined),
    updatePatient: vi.fn(),
    confirmUpcRound: vi.fn().mockResolvedValue(true),
    updatePatientMultiple: vi.fn(),
    updateClinicalCrib: vi.fn(),
    updateClinicalCribMultiple: vi.fn(),
    clearPatient: vi.fn().mockResolvedValue(true),
    clearAllBeds: vi.fn(),
    moveOrCopyPatient: vi.fn(),
    toggleBlockBed: vi.fn(),
    updateBlockedReason: vi.fn(),
    toggleExtraBed: vi.fn(),
    toggleBedType: vi.fn(),
    copyPatientToDate: vi.fn().mockResolvedValue(undefined),
    updateNurse: vi.fn(),
    updateTens: vi.fn(),
    updateDetailedStaffing: vi.fn(),
    updateHandoffChecklist: vi.fn(),
    updateHandoffNovedades: vi.fn(),
    updateHandoffStaff: vi.fn(),
    updateMedicalSignature: vi.fn(),
    updateMedicalHandoffDoctor: vi.fn(),
    markMedicalHandoffAsSent: vi.fn(),
    ensureMedicalHandoffSignatureLink: vi.fn(),
    resetMedicalHandoffState: vi.fn(),
    updateMedicalSpecialtyNote: vi.fn(),
    confirmMedicalSpecialtyNoChanges: vi.fn(),
    validateRecordSchema: vi.fn(),
    canMoveToDate: vi.fn().mockResolvedValue(true),
    ...options.overrides,
  } as DailyRecordContextType;
};

export const createCensusTestContextValue = (
  clinicalToday = '2026-03-10',
  overrides: Partial<CensusContextType> = {}
): CensusContextType =>
  ({
    dateNav: {
      selectedYear: Number(clinicalToday.slice(0, 4)),
      selectedMonth: Number(clinicalToday.slice(5, 7)) - 1,
      selectedDay: Number(clinicalToday.slice(8, 10)),
      currentDateString: clinicalToday,
      daysInMonth: 31,
      existingDaysInMonth: [],
      clinicalToday,
      goToClinicalToday: vi.fn(),
      setSelectedYear: vi.fn(),
      setSelectedMonth: vi.fn(),
      setSelectedDay: vi.fn(),
      navigateDays: vi.fn(),
      isSignatureMode: false,
    },
    fileOps: {} as CensusContextType['fileOps'],
    censusEmail: {} as CensusContextType['censusEmail'],
    nurseSignature: '',
    ...overrides,
  }) as CensusContextType;

export const createCensusTestMovementActionsValue = (
  overrides: Partial<DailyRecordMovementActions> = {}
): DailyRecordMovementActions => ({
  addDischarge: vi.fn(),
  updateDischarge: vi.fn(),
  deleteDischarge: vi.fn(),
  undoDischarge: vi.fn(),
  convertDischargeToCma: vi.fn(),
  convertDischargeToTransfer: vi.fn(),
  addTransfer: vi.fn(),
  updateTransfer: vi.fn(),
  deleteTransfer: vi.fn(),
  undoTransfer: vi.fn(),
  convertTransferToHomeDischarge: vi.fn(),
  convertTransferToCma: vi.fn(),
  addCMA: vi.fn(),
  deleteCMA: vi.fn(),
  updateCMA: vi.fn(),
  undoCMA: vi.fn(),
  convertCmaToHomeDischarge: vi.fn(),
  convertCmaToTransfer: vi.fn(),
  ...overrides,
});

export interface CensusTestHarnessProps {
  children?: React.ReactNode;
  queryClient?: QueryClient;
  repositories?: Partial<IRepositoryContainer>;
  /** When omitted, mounts the real `<UIProvider>` (including real confirm dialogs & toasts). */
  ui?: UIContextType;
  tableConfig?: TableConfigContextType;
  dailyRecord?: DailyRecordContextType;
  censusContext?: CensusContextType;
  actionCommands?: Partial<CensusActionCommandsContextType>;
  actionState?: Partial<CensusActionStateContextType>;
  /** When omitted, mounts `<CensusMovementActionsProvider>` if `includeMovementProvider` is true. */
  movementActions?: DailyRecordMovementActions;
  includeMovementProvider?: boolean;
}

const DEFAULT_ACTION_COMMANDS: CensusActionCommandsContextType = {
  handleRowAction: vi.fn(),
  executeMoveOrCopy: vi.fn(),
  executeDischarge: vi.fn(),
  executeTransfer: vi.fn(),
  handleEditDischarge: vi.fn(),
  handleEditTransfer: vi.fn(),
};

const DEFAULT_ACTION_STATE = {
  actionState: { type: null, sourceBedId: null, targetBedId: null },
  setActionState: vi.fn(),
  dischargeState: { isOpen: false, recordId: null, bedId: null },
  setDischargeState: vi.fn(),
  transferState: { isOpen: false, recordId: null, bedId: null },
  setTransferState: vi.fn(),
} as unknown as CensusActionStateContextType;

export const CensusTestHarness: React.FC<CensusTestHarnessProps> = ({
  children,
  queryClient,
  repositories,
  ui,
  tableConfig,
  dailyRecord,
  censusContext,
  actionCommands,
  actionState,
  movementActions,
  includeMovementProvider = false,
}) => {
  const resolvedClient = React.useMemo(() => queryClient ?? createTestQueryClient(), [queryClient]);
  const resolvedRepositories = React.useMemo(
    () => createRepositoryContainer(repositories),
    [repositories]
  );
  const resolvedTableConfig = React.useMemo(
    () => tableConfig ?? createCensusTestTableConfigValue(),
    [tableConfig]
  );
  const resolvedDailyRecord = React.useMemo(
    () => dailyRecord ?? createCensusTestDailyRecordValue(),
    [dailyRecord]
  );
  const resolvedCensusContext = React.useMemo(
    () =>
      censusContext ??
      createCensusTestContextValue(resolvedDailyRecord.record?.date ?? '2026-03-10'),
    [censusContext, resolvedDailyRecord.record?.date]
  );
  const resolvedCommands = React.useMemo(
    () => ({ ...DEFAULT_ACTION_COMMANDS, ...actionCommands }),
    [actionCommands]
  );
  const resolvedActionState = React.useMemo(
    () => ({ ...DEFAULT_ACTION_STATE, ...actionState }) as CensusActionStateContextType,
    [actionState]
  );

  let content = (
    <CensusActionStateContext.Provider value={resolvedActionState}>
      <CensusActionCommandsContext.Provider value={resolvedCommands}>
        {children}
      </CensusActionCommandsContext.Provider>
    </CensusActionStateContext.Provider>
  );

  if (movementActions) {
    content = (
      <CensusMovementActionsContext.Provider value={movementActions}>
        {content}
      </CensusMovementActionsContext.Provider>
    );
  } else if (includeMovementProvider) {
    content = <CensusMovementActionsProvider>{content}</CensusMovementActionsProvider>;
  }

  const withRecordAndTable = (
    <TableConfigContext.Provider value={resolvedTableConfig}>
      <CensusProvider value={resolvedCensusContext}>
        <DailyRecordProvider value={resolvedDailyRecord}>{content}</DailyRecordProvider>
      </CensusProvider>
    </TableConfigContext.Provider>
  );

  return (
    <QueryClientProvider client={resolvedClient}>
      <RepositoryProvider value={resolvedRepositories}>
        {ui ? (
          <UIContext.Provider value={ui}>{withRecordAndTable}</UIContext.Provider>
        ) : (
          <UIProvider>{withRecordAndTable}</UIProvider>
        )}
      </RepositoryProvider>
    </QueryClientProvider>
  );
};
