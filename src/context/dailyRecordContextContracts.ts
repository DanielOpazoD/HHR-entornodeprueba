import type { BedManagementActions } from '@/hooks/useBedManagement';
import type { PatientData } from '@/types/domain/patient';

import type {
  ApplyDailyRecordPatch,
  PersistDailyRecord,
} from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';

import type { CMAData } from '@/types/domain/movements';
import type { PatientMovementActions } from '@/types/movements';
import type { DailyRecordBootstrapPhase } from '@/hooks/controllers/dailyRecordBootstrapController';
import type { StabilityRules } from '@/hooks/useStabilityRules';
import type {
  DailyRecordStaffingDetailsV1,
  DetailedStaffingRole,
  DetailedStaffingShift,
} from '@/types/domain/dailyRecordStaffingDetails';

export type SyncStatus = 'idle' | 'saving' | 'saved' | 'local' | 'error';

export interface DailyRecordSyncStateSnapshot {
  syncStatus: SyncStatus;
  hasSaveException?: boolean;
}

export interface DailyRecordSyncState extends DailyRecordSyncStateSnapshot {
  lastSyncTime: Date | null;
  bootstrapPhase: DailyRecordBootstrapPhase;
}

export interface UseDailyRecordSyncResult
  extends DailyRecordSyncState, DailyRecordPersistenceActions {
  record: DailyRecord | null;
  setRecord: (
    record: DailyRecord | null | ((prev: DailyRecord | null) => DailyRecord | null)
  ) => void;
  refresh: () => void;
}

export interface DailyRecordDayActions {
  createDay: (sourceDate: string) => Promise<boolean>;
  resetDay: () => Promise<void>;
  refresh: () => void;
}

export interface DailyRecordPersistenceActions {
  saveAndUpdate: PersistDailyRecord;
  patchRecord: ApplyDailyRecordPatch;
}

// Some UI hosts handle multi-field edits synchronously. The dispatcher always awaits persistence.
export interface DailyRecordBedActions extends Omit<
  BedManagementActions,
  'updatePatientMultiple' | 'updateClinicalCribMultiple'
> {
  updatePatientMultiple: (
    bedId: string,
    fields: Partial<PatientData>
  ) => void | Promise<boolean | void>;
  updateClinicalCribMultiple: (
    bedId: string,
    fields: Partial<PatientData>
  ) => void | Promise<boolean | void>;
  copyPatientToDate: (bedId: string, targetDate: string, targetBedId?: string) => Promise<void>;
}

export interface DailyRecordStaffActions {
  updateShiftStaff: (
    role: DetailedStaffingRole,
    shift: DetailedStaffingShift,
    index: number,
    name: string
  ) => void;
  updateDetailedStaffing: (detail: DailyRecordStaffingDetailsV1) => Promise<void> | void;
}

export interface DailyRecordMovementActions extends PatientMovementActions {
  addCMA: (data: Omit<CMAData, 'id' | 'timestamp'>) => void;
  deleteCMA: (id: string) => void;
  updateCMA: (id: string, updates: Partial<CMAData>) => void;
  undoCMA: (item: CMAData) => void;
  convertCmaToHomeDischarge: (id: string) => void;
  convertCmaToTransfer: (id: string) => void;
}

export interface DailyRecordContextType
  extends
    DailyRecordSyncState,
    DailyRecordDayActions,
    DailyRecordPersistenceActions,
    DailyRecordBedActions {
  record: DailyRecord | null;
  stabilityRules: StabilityRules;
}
