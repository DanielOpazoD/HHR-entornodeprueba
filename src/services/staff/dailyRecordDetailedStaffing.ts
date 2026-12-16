import { getShiftSchedule, type ShiftSchedule } from '@/utils/clinicalDayUtils';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type {
  DailyRecordStaffingDetailsV1,
  DetailedStaffAssignment,
  DetailedStaffingRole,
  DetailedStaffingShift,
} from '@/types/domain/dailyRecordStaffingDetails';
import { resolveDetailedStaffingStandardNames } from '@/services/staff/dailyRecordStaffingStandardNames';

const STANDARD_SLOT_COUNT = {
  nurse: 2,
  tens: 3,
} as const;

export type DailyRecordDetailedStaffingShape = {
  date?: string;
  nursesDayShift?: string[] | null;
  nursesNightShift?: string[] | null;
  tensDayShift?: string[] | null;
  tensNightShift?: string[] | null;
  staffingDetailsV1?: DailyRecordStaffingDetailsV1;
};

export interface ShiftRoleStaffingMeta {
  extraCount: number;
  hasSpecialSchedule: boolean;
}

const ensureStringArray = (value?: string[] | null, expectedLength = 0): string[] => {
  const safeValue = Array.isArray(value) ? value.map(item => item || '') : [];
  while (safeValue.length < expectedLength) {
    safeValue.push('');
  }
  return safeValue.slice(0, Math.max(expectedLength, safeValue.length));
};

const getRoleCollectionKey = (role: DetailedStaffingRole): 'nurses' | 'tens' =>
  role === 'nurse' ? 'nurses' : 'tens';
export const getDetailedShiftRoleAssignments = (
  detail: DailyRecordStaffingDetailsV1,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole
): DetailedStaffAssignment[] => detail[shift][getRoleCollectionKey(role)];
const getExistingShiftRoleAssignments = (
  detail: DailyRecordStaffingDetailsV1 | undefined,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole
): DetailedStaffAssignment[] | undefined => detail?.[shift][getRoleCollectionKey(role)];
const getStandardSchedule = (schedule: ShiftSchedule, shift: DetailedStaffingShift) =>
  shift === 'day'
    ? { startTime: schedule.dayStart, endTime: schedule.dayEnd }
    : { startTime: schedule.nightStart, endTime: schedule.nightEnd };

const cloneAssignment = (assignment: DetailedStaffAssignment): DetailedStaffAssignment => ({
  ...assignment,
});
const sortAssignments = (assignments: DetailedStaffAssignment[]): DetailedStaffAssignment[] =>
  [...assignments].sort((left, right) => {
    const leftIndex = left.standardSlotIndex ?? Number.MAX_SAFE_INTEGER;
    const rightIndex = right.standardSlotIndex ?? Number.MAX_SAFE_INTEGER;
    return leftIndex - rightIndex;
  });
const normalizeRoleAssignments = ({
  schedule,
  shift,
  role,
  legacyNames,
  assignments,
}: {
  schedule: ShiftSchedule;
  shift: DetailedStaffingShift;
  role: DetailedStaffingRole;
  legacyNames: string[];
  assignments?: DetailedStaffAssignment[];
}): DetailedStaffAssignment[] => {
  const { startTime, endTime } = getStandardSchedule(schedule, shift);
  const standardAssignments = Array.from(
    { length: STANDARD_SLOT_COUNT[role] },
    (_, index): DetailedStaffAssignment => ({
      id: `${shift}-${role}-standard-${index}`,
      name: legacyNames[index] || '',
      role,
      slotType: 'standard',
      standardSlotIndex: index,
      startTime,
      endTime,
    })
  );
  const extras: DetailedStaffAssignment[] = [];

  assignments?.forEach(assignment => {
    const normalizedAssignment: DetailedStaffAssignment = {
      ...cloneAssignment(assignment),
      id:
        assignment.id ||
        (assignment.slotType === 'standard'
          ? `${shift}-${role}-standard-${assignment.standardSlotIndex ?? 0}`
          : `${shift}-${role}-extra-${extras.length}`),
      role,
      slotType: assignment.slotType === 'extra' ? 'extra' : 'standard',
      startTime: assignment.startTime || startTime,
      endTime: assignment.endTime || endTime,
    };

    if (
      normalizedAssignment.slotType === 'standard' &&
      typeof normalizedAssignment.standardSlotIndex === 'number' &&
      normalizedAssignment.standardSlotIndex >= 0 &&
      normalizedAssignment.standardSlotIndex < standardAssignments.length
    ) {
      const target = standardAssignments[normalizedAssignment.standardSlotIndex];
      if (target) {
        standardAssignments[normalizedAssignment.standardSlotIndex] = {
          ...target,
          ...normalizedAssignment,
          id: normalizedAssignment.id,
          name: normalizedAssignment.name || target.name,
          standardSlotIndex: normalizedAssignment.standardSlotIndex,
        };
        return;
      }
    }

    extras.push({
      ...normalizedAssignment,
      id: normalizedAssignment.id || `${shift}-${role}-extra-${extras.length}`,
      slotType: 'extra',
      standardSlotIndex: undefined,
    });
  });

  return [...sortAssignments(standardAssignments), ...extras];
};

export const resolveDetailedStaffingState = (
  record: DailyRecordDetailedStaffingShape | null | undefined,
  fallbackDate?: string
): DailyRecordStaffingDetailsV1 => {
  const date = record?.date || fallbackDate;
  if (!date) {
    throw new Error('resolveDetailedStaffingState requires a date');
  }

  const schedule = getShiftSchedule(date);
  return {
    day: {
      nurses: normalizeRoleAssignments({
        schedule,
        shift: 'day',
        role: 'nurse',
        legacyNames: ensureStringArray(record?.nursesDayShift, STANDARD_SLOT_COUNT.nurse),
        assignments: getExistingShiftRoleAssignments(record?.staffingDetailsV1, 'day', 'nurse'),
      }),
      tens: normalizeRoleAssignments({
        schedule,
        shift: 'day',
        role: 'tens',
        legacyNames: ensureStringArray(record?.tensDayShift, STANDARD_SLOT_COUNT.tens),
        assignments: record?.staffingDetailsV1?.day?.tens,
      }),
    },
    night: {
      nurses: normalizeRoleAssignments({
        schedule,
        shift: 'night',
        role: 'nurse',
        legacyNames: ensureStringArray(record?.nursesNightShift, STANDARD_SLOT_COUNT.nurse),
        assignments: getExistingShiftRoleAssignments(record?.staffingDetailsV1, 'night', 'nurse'),
      }),
      tens: normalizeRoleAssignments({
        schedule,
        shift: 'night',
        role: 'tens',
        legacyNames: ensureStringArray(record?.tensNightShift, STANDARD_SLOT_COUNT.tens),
        assignments: record?.staffingDetailsV1?.night?.tens,
      }),
    },
  };
};

const cloneDetail = (detail: DailyRecordStaffingDetailsV1): DailyRecordStaffingDetailsV1 => ({
  day: {
    nurses: getDetailedShiftRoleAssignments(detail, 'day', 'nurse').map(cloneAssignment),
    tens: getDetailedShiftRoleAssignments(detail, 'day', 'tens').map(cloneAssignment),
  },
  night: {
    nurses: getDetailedShiftRoleAssignments(detail, 'night', 'nurse').map(cloneAssignment),
    tens: getDetailedShiftRoleAssignments(detail, 'night', 'tens').map(cloneAssignment),
  },
});

const withUpdatedShiftRoleAssignments = (
  detail: DailyRecordStaffingDetailsV1,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole,
  updater: (assignments: DetailedStaffAssignment[]) => DetailedStaffAssignment[]
): DailyRecordStaffingDetailsV1 => {
  const nextDetail = cloneDetail(detail);
  const collectionKey = getRoleCollectionKey(role);
  nextDetail[shift][collectionKey] = updater(nextDetail[shift][collectionKey]);
  return nextDetail;
};

export const buildDetailedStaffingPatch = (
  detail: DailyRecordStaffingDetailsV1
): DailyRecordPatch => {
  const { nursesDayShift, nursesNightShift, tensDayShift, tensNightShift } =
    resolveDetailedStaffingStandardNames(detail);

  return {
    nurses: [...nursesDayShift],
    nursesDayShift,
    nursesNightShift,
    tensDayShift,
    tensNightShift,
    staffingDetailsV1: cloneDetail(detail),
  };
};

export const resolveShiftRoleStaffingMeta = (
  detail: DailyRecordStaffingDetailsV1,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole
): ShiftRoleStaffingMeta => {
  const collectionKey = getRoleCollectionKey(role);
  const assignments = detail[shift][collectionKey];
  const standardSchedule = assignments.find(assignment => assignment.slotType === 'standard');

  return {
    extraCount: assignments.filter(assignment => assignment.slotType === 'extra').length,
    hasSpecialSchedule: assignments.some(assignment => {
      if (assignment.slotType !== 'standard' && !assignment.name.trim()) {
        return false;
      }

      if (!standardSchedule) {
        return false;
      }

      return (
        assignment.startTime !== standardSchedule.startTime ||
        assignment.endTime !== standardSchedule.endTime
      );
    }),
  };
};

export const updateDetailedStaffingStandardSlot = (
  detail: DailyRecordStaffingDetailsV1,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole,
  index: number,
  name: string
): DailyRecordStaffingDetailsV1 =>
  withUpdatedShiftRoleAssignments(detail, shift, role, assignments =>
    assignments.map(assignment => {
      if (assignment.slotType !== 'standard' || assignment.standardSlotIndex !== index) {
        return assignment;
      }

      return {
        ...assignment,
        name,
      };
    })
  );

export const updateDetailedStaffingAssignment = (
  detail: DailyRecordStaffingDetailsV1,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole,
  assignmentId: string,
  updates: Partial<Pick<DetailedStaffAssignment, 'name' | 'startTime' | 'endTime'>>
): DailyRecordStaffingDetailsV1 =>
  withUpdatedShiftRoleAssignments(detail, shift, role, assignments =>
    assignments.map(assignment =>
      assignment.id === assignmentId ? { ...assignment, ...updates } : assignment
    )
  );

export const addDetailedStaffingExtra = (
  detail: DailyRecordStaffingDetailsV1,
  date: string,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole
): DailyRecordStaffingDetailsV1 => {
  const { startTime, endTime } = getStandardSchedule(getShiftSchedule(date), shift);

  return withUpdatedShiftRoleAssignments(detail, shift, role, assignments => [
    ...assignments,
    {
      id: `${shift}-${role}-extra-${Date.now()}`,
      name: '',
      role,
      slotType: 'extra',
      startTime,
      endTime,
    },
  ]);
};

export const removeDetailedStaffingExtra = (
  detail: DailyRecordStaffingDetailsV1,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole,
  assignmentId: string
): DailyRecordStaffingDetailsV1 =>
  withUpdatedShiftRoleAssignments(detail, shift, role, assignments =>
    assignments.filter(assignment => assignment.id !== assignmentId)
  );

export const resetDetailedStaffingAssignmentToStandard = (
  detail: DailyRecordStaffingDetailsV1,
  date: string,
  shift: DetailedStaffingShift,
  role: DetailedStaffingRole,
  assignmentId: string
): DailyRecordStaffingDetailsV1 => {
  const { startTime, endTime } = getStandardSchedule(getShiftSchedule(date), shift);

  return withUpdatedShiftRoleAssignments(detail, shift, role, assignments =>
    assignments.map(assignment =>
      assignment.id === assignmentId
        ? {
            ...assignment,
            startTime,
            endTime,
          }
        : assignment
    )
  );
};
