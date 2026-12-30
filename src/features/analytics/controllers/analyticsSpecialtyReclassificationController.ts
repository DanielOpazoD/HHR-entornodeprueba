import {
  getActiveCma,
  getActiveDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import type { MinsalMovementKind, SpecialtyReclassification } from '@/types/domain/minsal';
import type { DailyRecordMovementState as DailyRecord } from '@/types/domain/dailyRecordSlices';
import { createReportingSpecialtyResolver } from '@/services/calculations/minsal/specialtyReporting';
import { normalizeMovementReportingSnapshot } from '@/services/calculations/minsal/movementCompatibility';
import { resolveExitDate } from '@/services/calculations/minsal/minsalEpisodeTraceability';

export interface AnalyticsMovementReclassificationRow {
  key: string;
  /** Owning census record date (persisted key for specialty reclassifications). */
  date: string;
  /** Effective movement date used for period attribution (defaults to `date`). */
  effectiveDate?: string;
  movementKind: MinsalMovementKind;
  movementId: string;
  patientName: string;
  rut: string;
  diagnosis: string;
  originalSpecialty: string;
  reportingSpecialty: string;
  reportingSpecialtySource: 'original' | 'grouped' | 'manual';
}

export const buildAnalyticsMovementReclassificationRows = (
  records: DailyRecord[],
  specialtyReclassifications: SpecialtyReclassification[],
  period?: { startDate: string; endDate: string }
): AnalyticsMovementReclassificationRow[] => {
  const resolve = createReportingSpecialtyResolver({ specialtyReclassifications });
  const uniqueByDate = new Map<string, DailyRecord>();
  for (const record of records) uniqueByDate.set(record.date, record);
  const orderedRecords = Array.from(uniqueByDate.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );
  const seenAccredited = new Set<string>();
  const rows: AnalyticsMovementReclassificationRow[] = [];
  for (const record of orderedRecords) {
    const { date } = record;
    for (const [movementKind, items] of [
      ['discharge', getActiveDischarges(record.discharges)],
      ['transfer', getActiveTransfers(record.transfers)],
      ['cma', getActiveCma(record.cma)],
    ] as const) {
      for (const item of items) {
        const effectiveDate = resolveExitDate(item, date);
        if (period && (effectiveDate < period.startDate || effectiveDate > period.endDate)) {
          continue;
        }
        const accreditedEpisodeId = resolveAccreditedClinicalEpisodeId(item);
        const dedupKey = accreditedEpisodeId ? `${movementKind}:${accreditedEpisodeId}` : null;
        if (dedupKey && seenAccredited.has(dedupKey)) {
          continue;
        }
        if (dedupKey) seenAccredited.add(dedupKey);

        const snapshot = movementKind === 'cma' ? item : normalizeMovementReportingSnapshot(item);
        const movementId = item.id;
        rows.push({
          key: `${date}:${movementKind}:${movementId}`,
          date,
          effectiveDate,
          movementKind,
          movementId,
          patientName: item.patientName || '',
          rut: item.rut || '',
          diagnosis: snapshot.diagnosis || item.diagnosis || '',
          ...resolve({ specialty: snapshot.specialty, movementKind, movementId, date }),
        });
      }
    }
  }
  return rows.sort(
    (a, b) =>
      (a.effectiveDate || a.date).localeCompare(b.effectiveDate || b.date) ||
      a.date.localeCompare(b.date)
  );
};

export type ReclassificationTarget = Pick<
  AnalyticsMovementReclassificationRow,
  'date' | 'movementKind' | 'movementId'
>;

export const buildReclassificationRequest = (
  { date, movementKind, movementId }: ReclassificationTarget,
  specialty: string
) => ({
  date,
  movementKind,
  movementId,
  reportingSpecialty: specialty || null,
});
