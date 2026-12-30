import { calculateDailySnapshot } from '@/services/calculations/minsal/snapshot';
import { resolveExitDate } from '@/services/calculations/minsal/minsalEpisodeTraceability';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import {
  getActiveTransfers,
  getStatisticalDischarges,
} from '@/domain/movements/movementTombstonePolicy';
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
 * Generate daily trend data for charts, attributing exits by effective `movementDate`.
 */
export function generateDailyTrend(
  records: MinsalDailyRecord[],
  period?: { startDate: string; endDate: string }
): DailyStatsSnapshot[] {
  const exitsByDate = new Map<string, { egresos: number; fallecidos: number }>();
  const seen = new Set<string>();
  const bump = (date: string, isDeceased: boolean) => {
    const entry = exitsByDate.get(date) ?? { egresos: 0, fallecidos: 0 };
    entry.egresos += 1;
    if (isDeceased) entry.fallecidos += 1;
    exitsByDate.set(date, entry);
  };

  const byDate = new Map<string, MinsalDailyRecord>();
  for (const record of records) byDate.set(record.date, record);
  const uniqueRecords = Array.from(byDate.values());

  for (const record of uniqueRecords) {
    for (const discharge of getStatisticalDischarges(record.discharges)) {
      const ep = resolveAccreditedClinicalEpisodeId(discharge);
      const key = ep ? `discharge:${ep}` : '';
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      bump(resolveExitDate(discharge, record.date), discharge.status === 'Fallecido');
    }
    for (const transfer of getActiveTransfers(record.transfers)) {
      const ep = resolveAccreditedClinicalEpisodeId(transfer);
      const key = ep ? `transfer:${ep}` : '';
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      bump(resolveExitDate(transfer, record.date), false);
    }
  }

  const scopedRecords = period
    ? uniqueRecords.filter(
        record => record.date >= period.startDate && record.date <= period.endDate
      )
    : uniqueRecords;
  const scopedRecordByDate = new Map(scopedRecords.map(record => [record.date, record]));
  const trendDates = new Set<string>(scopedRecordByDate.keys());
  for (const date of exitsByDate.keys()) {
    if (!period || (date >= period.startDate && date <= period.endDate)) {
      trendDates.add(date);
    }
  }

  return Array.from(trendDates)
    .sort((a, b) => a.localeCompare(b))
    .map(date => {
      const record = scopedRecordByDate.get(date);
      const totals = exitsByDate.get(date);
      if (record) {
        const base = calculateDailySnapshot(record);
        return {
          ...base,
          egresos: totals?.egresos ?? 0,
          fallecidos: totals?.fallecidos ?? 0,
        };
      }
      return {
        date,
        ocupadas: 0,
        bloqueadas: 0,
        disponibles: 0,
        tasaOcupacion: 0,
        egresos: totals?.egresos ?? 0,
        fallecidos: totals?.fallecidos ?? 0,
        hasCensusRecord: false,
      };
    });
}

export type { SpecialtyTraceabilityType } from '@/features/analytics/types/minsalTypes';
