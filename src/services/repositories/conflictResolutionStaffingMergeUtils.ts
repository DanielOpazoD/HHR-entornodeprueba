import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ConflictResolutionTraceContext } from '@/services/repositories/conflictResolutionTrace';
import { resolveStoredDayShiftSlots } from '@/services/staff/dailyRecordStaffing';

const isVacantStaffingSlot = (value: string | null | undefined): boolean => {
  const normalized = String(value ?? '').trim();
  return normalized === '' || normalized === '--' || normalized === 'Vacante';
};

export const STAFFING_SLOT_ARRAY_FIELDS = [
  'nursesNightShift',
  'tensDayShift',
  'tensNightShift',
] as const;
export type StaffingField = 'nursesDayShift' | (typeof STAFFING_SLOT_ARRAY_FIELDS)[number];

export const resolveStaffingSlotArray = (
  remote: DailyRecord,
  local: DailyRecord,
  path: StaffingField,
  preferLocal: boolean,
  traceContext: ConflictResolutionTraceContext,
  preservePreferredVacancies = false
): string[] => {
  const slots = (record: DailyRecord) =>
    path === 'nursesDayShift' ? resolveStoredDayShiftSlots(record) : record[path] || [];
  const preferred = slots(preferLocal ? local : remote);
  const secondary = slots(preferLocal ? remote : local);
  const length = Math.max(preferred.length, secondary.length);

  traceContext.add({
    path,
    strategy: 'merge_fixed_staffing_slots',
    winner: 'merged',
    reason: preservePreferredVacancies
      ? 'staffing_slots_preserve_explicit_preferred_vacancies'
      : preferLocal
        ? 'staffing_slots_prefer_local_fill_vacancies'
        : 'staffing_slots_prefer_remote_fill_vacancies',
  });

  return Array.from({ length }, (_, index) => {
    const preferredValue = preferred[index] ?? '';
    const secondaryValue = secondary[index] ?? '';
    if (preservePreferredVacancies || !isVacantStaffingSlot(preferredValue)) {
      return preferredValue;
    }
    return isVacantStaffingSlot(secondaryValue) ? preferredValue : secondaryValue;
  });
};
