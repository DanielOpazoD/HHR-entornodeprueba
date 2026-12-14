import type { DischargeData, TransferData } from '@/types/domain/movements';
import { classifyPatientMovementForRecord } from '@/domain/clinical-episode/clinicalEpisode';
import {
  type DailyRecordDetailedStaffingShape,
  resolveDetailedStaffingState,
  resolveShiftRoleStaffingMeta,
} from '@/services/staff/dailyRecordDetailedStaffing';
import { resolveDetailedStaffingStandardNames } from '@/services/staff/dailyRecordStaffingStandardNames';
import {
  getActiveDischarges,
  getActiveTransfers,
  getActiveMovements,
} from '@/domain/movements/movementTombstonePolicy';

export interface CensusHeaderPatientContract {
  patientName?: string;
  isBlocked?: boolean;
  admissionDate?: string;
  admissionTime?: string;
  clinicalCrib?: CensusHeaderPatientContract;
}

export interface MovementSummaryState {
  discharges: DischargeData[];
  transfers: TransferData[];
  cmaCount: number;
  admissionsCount: number;
}

export interface MovementsInput {
  discharges?: DischargeData[] | null;
  transfers?: TransferData[] | null;
  cma?: Array<{ id: string }> | null;
  admissionsCount?: number | null;
}

interface AdmissionsInput {
  beds?: Record<string, CensusHeaderPatientContract | undefined> | null;
  recordDate?: string;
}

const ensureStringArray = (value?: string[] | null): string[] =>
  Array.isArray(value) ? value : [];

export const resolveHeaderStaff = (input?: DailyRecordDetailedStaffingShape | null) => {
  const detail = input?.date ? resolveDetailedStaffingState(input) : null;
  const indicators = (role: 'nurse' | 'tens') => ({
    day: detail
      ? resolveShiftRoleStaffingMeta(detail, 'day', role)
      : { extraCount: 0, hasSpecialSchedule: false },
    night: detail
      ? resolveShiftRoleStaffingMeta(detail, 'night', role)
      : { extraCount: 0, hasSpecialSchedule: false },
  });
  return {
    staffDetailsState: detail,
    staffSelectorsState: detail
      ? resolveDetailedStaffingStandardNames(detail)
      : {
          nursesDayShift: ensureStringArray(input?.nursesDayShift),
          nursesNightShift: ensureStringArray(input?.nursesNightShift),
          tensDayShift: ensureStringArray(input?.tensDayShift),
          tensNightShift: ensureStringArray(input?.tensNightShift),
        },
    staffIndicatorsState: {
      nurseIndicators: indicators('nurse'),
      tensIndicators: indicators('tens'),
    },
  };
};

export const resolveMovementSummaryState = (
  input?: MovementsInput | null
): MovementSummaryState => ({
  discharges: getActiveDischarges(input?.discharges),
  transfers: getActiveTransfers(input?.transfers),
  cmaCount: getActiveMovements(input?.cma).length,
  admissionsCount: Math.max(0, input?.admissionsCount || 0),
});

export const resolveAdmissionsCountForRecord = ({ beds, recordDate }: AdmissionsInput): number => {
  if (!recordDate || !beds) return 0;
  const isAdmission = (patient?: CensusHeaderPatientContract) =>
    patient?.patientName?.trim() &&
    !patient.isBlocked &&
    classifyPatientMovementForRecord(recordDate, patient).isNewAdmission;
  let count = 0;
  for (const patient of Object.values(beds)) {
    if (isAdmission(patient)) count++;
    if (isAdmission(patient?.clinicalCrib)) count++;
  }
  return count;
};
