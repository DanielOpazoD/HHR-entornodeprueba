import { calculateDailySnapshot } from '@/services/calculations/minsal/snapshot';
import type { DailyStatsSnapshot } from '@/types/domain/minsal';
import type { DailyRecordMovementState as MinsalDailyRecord } from '@/types/domain/dailyRecordSlices';

// Re-exports
export { getDateRangeFromPreset } from './minsal/dateUtils';
export {
  calculateMinsalStats,
  filterRecordsByDateRange,
} from '@/services/calculations/minsal/calculator';
export {
  normalizeSpecialty,
  normalizeEvacuationMethodLabel,
  isFachEvacuationMethod,
} from '@/services/calculations/minsal/normalization';
export { calculateDailySnapshot };
export { buildSpecialtyTraceability } from './minsal/traceability';

/**
 * Generate daily trend data for charts
 */
export function generateDailyTrend(records: MinsalDailyRecord[]): DailyStatsSnapshot[] {
  return records
    .map(record => calculateDailySnapshot(record))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export type { SpecialtyTraceabilityType } from '@/features/analytics/types/minsalTypes';
