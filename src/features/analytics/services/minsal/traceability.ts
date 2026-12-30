import type {
  MinsalCalculationOptions,
  PatientTraceability,
  SpecialtyStats,
} from '@/types/domain/minsal';
import { SpecialtyTraceabilityType } from '@/features/analytics/types/minsalTypes';
import type { DailyRecordMovementState as MinsalDailyRecord } from '@/types/domain/dailyRecordSlices';
import { calculateMinsalStats } from '@/services/calculations/minsal/calculator';
import { normalizeSpecialty } from '@/services/calculations/minsal/normalization';
import { calculateDischargeStayDays } from '@/utils/clinicalDayUtils';

export const getStayDays = (patient: PatientTraceability) =>
  calculateDischargeStayDays(patient.admissionDate, patient.dischargeDate);

export function specialtyPatients(
  row: SpecialtyStats,
  type: Exclude<SpecialtyTraceabilityType, 'cma'>
) {
  switch (type) {
    case 'dias-cama':
      return row.diasOcupadosList;
    case 'egresos':
      // El cálculo de estada conserva todas las salidas, incluidos los traslados.
      return row.egresosList?.filter(
        p =>
          p.movementKind !== 'transfer' &&
          (p.movementKind === 'discharge' ||
            !row.trasladosList?.some(
              t => t === p || (p.movementId && p.movementId === t.movementId && p.date === t.date)
            ))
      );
    case 'estada':
      return row.egresosList?.filter(p => getStayDays(p) !== null);
    default:
      return row[`${type}List`];
  }
}

export function buildSpecialtyTraceability(
  records: MinsalDailyRecord[],
  specialty: string,
  type: SpecialtyTraceabilityType,
  options: MinsalCalculationOptions = {},
  period?: { startDate: string; endDate: string }
): PatientTraceability[] {
  let startDate = period?.startDate ?? records[0]?.date;
  if (!startDate) return [];
  let endDate = period?.endDate ?? startDate;
  if (!period) {
    for (const { date } of records) {
      if (date < startDate) startDate = date;
      if (date > endDate) endDate = date;
    }
  }
  const stats = calculateMinsalStats(records, startDate, endDate, options);
  const normalizedSpecialty = normalizeSpecialty(specialty);

  if (type === 'cma') {
    const cmaRow = stats.cma?.porEspecialidad.find(
      item => normalizeSpecialty(String(item.specialty)) === normalizedSpecialty
    );
    return cmaRow?.pacientesList ?? [];
  }

  const specialtyRow = stats.porEspecialidad.find(
    item => normalizeSpecialty(String(item.specialty)) === normalizedSpecialty
  );
  return specialtyRow ? (specialtyPatients(specialtyRow, type) ?? []) : [];
}
