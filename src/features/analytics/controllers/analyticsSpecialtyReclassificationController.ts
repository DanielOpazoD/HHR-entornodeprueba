import {
  getActiveCma,
  getActiveDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';
import type { MinsalMovementKind, SpecialtyReclassification } from '@/types/domain/minsal';
import type { DailyRecordMovementState as DailyRecord } from '@/types/domain/dailyRecordSlices';
import { createReportingSpecialtyResolver } from '@/services/calculations/minsal/specialtyReporting';
import { normalizeMovementReportingSnapshot } from '@/services/calculations/minsal/movementCompatibility';

export interface AnalyticsMovementReclassificationRow {
  key: string;
  date: string;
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
  specialtyReclassifications: SpecialtyReclassification[]
): AnalyticsMovementReclassificationRow[] => {
  const resolve = createReportingSpecialtyResolver({ specialtyReclassifications });
  const rows: AnalyticsMovementReclassificationRow[] = [];
  for (const record of [...records].sort((a, b) => a.date.localeCompare(b.date))) {
    const { date } = record;
    for (const [movementKind, items] of [
      ['discharge', getActiveDischarges(record.discharges)],
      ['transfer', getActiveTransfers(record.transfers)],
      ['cma', getActiveCma(record.cma)],
    ] as const) {
      for (const item of items) {
        const snapshot = movementKind === 'cma' ? item : normalizeMovementReportingSnapshot(item);
        const movementId = item.id;
        rows.push({
          key: `${date}:${movementKind}:${movementId}`,
          date,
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
  return rows;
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
