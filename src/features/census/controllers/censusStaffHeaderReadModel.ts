import type { Statistics } from '@/features/census/types/statistics';
import type { CensusHeaderPatientContract } from '@/features/census/controllers/censusStaffHeaderController';
import {
  type CensusAccessProfile,
  isSpecialistCensusAccessProfile,
} from '@/shared/access/censusAccessProfile';
import {
  resolveAdmissionsCountForRecord,
  resolveHeaderStaff,
  resolveMovementSummaryState,
  type MovementsInput,
} from './censusStaffHeaderController';
import type { DailyRecordDetailedStaffingShape } from '@/services/staff/dailyRecordDetailedStaffing';

export const buildCensusStaffHeaderReadModel = ({
  readOnly,
  stats,
  accessProfile,
  beds,
  recordDate,
  staffData,
  movementsData,
}: {
  readOnly: boolean;
  stats: Statistics | null;
  accessProfile: CensusAccessProfile;
  beds?: Record<string, CensusHeaderPatientContract | undefined> | null;
  recordDate?: string;
  staffData?: DailyRecordDetailedStaffingShape | null;
  movementsData?: MovementsInput | null;
}) => {
  const admissionsCount = resolveAdmissionsCountForRecord({
    beds,
    recordDate,
  });
  const movementSummaryState = resolveMovementSummaryState({
    ...(movementsData || {}),
    admissionsCount,
  });
  const specialistAccess = isSpecialistCensusAccessProfile(accessProfile);

  return {
    specialistAccess,
    ...resolveHeaderStaff(staffData),
    movementSummaryState,
    selectorsClassName: readOnly ? 'pointer-events-none opacity-80' : '',
    showSummary: Boolean(stats) && !specialistAccess,
  };
};
