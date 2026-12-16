import type { MinsalCalculationOptions, MinsalStatistics } from '@/types/domain/minsal';
import type {
  AnalyticsDataQualityIssue,
  MinsalComparisonSummary,
} from '@/features/analytics/types/minsalTypes';
import type { DailyRecordMovementState as MinsalDailyRecord } from '@/types/domain/dailyRecordSlices';
import {
  getStatisticalDischarges,
  getActiveTransfers,
  getActiveCma,
} from '@/domain/movements/movementTombstonePolicy';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { documentIdentityKey } from '@/utils/rutUtils';
import { resolveMovementDocumentType } from '@/types/domain/movements';
import { normalizeMovementReportingSnapshot } from '@/services/calculations/minsal/movementCompatibility';
import { createReportingSpecialtyResolver } from '@/services/calculations/minsal/specialtyReporting';
import { calculateDischargeStayDays } from '@/utils/clinicalDayUtils';

export const resolvePreviousMinsalPeriod = (
  startDate: string,
  endDate: string
): Pick<MinsalComparisonSummary, 'previousPeriodStart' | 'previousPeriodEnd'> => {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000) + 1);
  const previousEnd = new Date(start);
  previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
  const previousStart = new Date(previousEnd);
  previousStart.setUTCDate(previousStart.getUTCDate() - days + 1);

  return {
    previousPeriodStart: previousStart.toISOString().slice(0, 10),
    previousPeriodEnd: previousEnd.toISOString().slice(0, 10),
  };
};

const roundMetric = (value: number): number => Math.round(value * 10) / 10;

const buildMetric = (current: number, previous?: number | null) => {
  if (previous === undefined || previous === null) {
    return {
      current,
      previous: null,
      absoluteDelta: null,
      relativeDelta: null,
      direction: 'unavailable' as const,
    };
  }

  const absoluteDelta = roundMetric(current - previous);
  return {
    current,
    previous,
    absoluteDelta,
    relativeDelta: previous !== 0 ? roundMetric((absoluteDelta / previous) * 100) : null,
    direction:
      absoluteDelta > 0
        ? ('up' as const)
        : absoluteDelta < 0
          ? ('down' as const)
          : ('flat' as const),
  };
};

export const buildMinsalComparisonSummary = (
  current: MinsalStatistics,
  previous: MinsalStatistics | null
): MinsalComparisonSummary => ({
  periodStart: current.periodStart,
  periodEnd: current.periodEnd,
  previousPeriodStart: previous?.periodStart ?? current.periodStart,
  previousPeriodEnd: previous?.periodEnd ?? current.periodEnd,
  tasaOcupacion: buildMetric(current.tasaOcupacion, previous?.tasaOcupacion),
  egresosTotal: buildMetric(current.egresosTotal, previous?.egresosTotal),
  promedioDiasEstada: buildMetric(current.promedioDiasEstada, previous?.promedioDiasEstada),
  cmaTotal: buildMetric(current.cma?.total ?? 0, previous?.cma?.total),
  mortalidadHospitalaria: buildMetric(
    current.mortalidadHospitalaria,
    previous?.mortalidadHospitalaria
  ),
});

export const buildAnalyticsDataQualityIssues = (
  records: MinsalDailyRecord[],
  options: MinsalCalculationOptions = {}
): AnalyticsDataQualityIssue[] => {
  const resolveReportingSpecialty = createReportingSpecialtyResolver(options);
  const issues: AnalyticsDataQualityIssue[] = [];
  for (const record of records) {
    const { date } = record;
    const seen = new Map<string, { id?: string; admission?: string }[]>();
    const flagged = new Set<string>();
    function review(
      movementKind: NonNullable<AnalyticsDataQualityIssue['movementKind']>,
      movementId: string,
      person: {
        patientName?: string;
        rut?: string;
        clinicalEpisodeId?: string;
        admissionDate?: string;
        specialty?: string;
      },
      documentType?: 'RUT' | 'Pasaporte'
    ) {
      const { patientName, rut, specialty, admissionDate } = person;
      const base = { date, movementKind, movementId, patientName, rut };
      const add = (
        title: string,
        description: string,
        severity: AnalyticsDataQualityIssue['severity'] = 'critico'
      ) => {
        const issue: AnalyticsDataQualityIssue = {
          ...base,
          id: [date, movementKind, movementId, title].join('|'),
          severity,
          title,
          description,
        };
        issues.push(issue);
        return issue;
      };
      const key = documentIdentityKey(rut, documentType);
      if (key && !flagged.has(key)) {
        const events = seen.get(key) ?? [];
        const id = resolveAccreditedClinicalEpisodeId(person);
        // A discharge and a new admission can legitimately share a census day.
        const repeats = events.some(previous =>
          id && previous.id
            ? id === previous.id
            : !admissionDate || !previous.admission || admissionDate === previous.admission
        );
        if (repeats) {
          flagged.add(key);
          add(
            'Posible duplicado',
            'Revisa si los movimientos corresponden al mismo ingreso.',
            'advertencia'
          );
        }
        events.push({ id, admission: admissionDate });
        seen.set(key, events);
      }
      const resolution = resolveReportingSpecialty({
        specialty: typeof specialty === 'string' ? specialty : undefined,
        movementKind: movementKind === 'bed' ? undefined : movementKind,
        movementId,
        date,
      });
      if (resolution.reportingSpecialty === 'Sin Especialidad') {
        const issue = add(
          'Paciente sin especialidad',
          'Falta la especialidad para el informe.',
          'advertencia'
        );
        if (movementKind !== 'bed' && movementId)
          issue.reclassify = { date, movementKind, movementId };
      }
      return add;
    }
    for (const [bedId, bed] of Object.entries(record.beds ?? {})) {
      if (bed?.patientName?.trim() && !bed.isBlocked) review('bed', bedId, bed, bed.documentType);
    }
    for (const [kind, movements] of [
      ['discharge', getStatisticalDischarges(record.discharges)],
      ['transfer', getActiveTransfers(record.transfers)],
    ] as const) {
      for (const movement of movements) {
        const snapshot = normalizeMovementReportingSnapshot(movement);
        const add = review(kind, movement.id, snapshot, resolveMovementDocumentType(movement));
        if (
          snapshot.admissionDate &&
          calculateDischargeStayDays(snapshot.admissionDate, movement.movementDate || date) === null
        )
          add('Estadía imposible', 'Revisa la fecha de ingreso y la fecha de salida.');
      }
    }
    for (const item of getActiveCma(record.cma)) {
      const add = review('cma', item.id, item, resolveMovementDocumentType(item));
      if (!item.interventionType?.trim())
        add(
          'CMA/PMA sin tipo de intervención',
          'Revisa si corresponde a una cirugía o a un procedimiento ambulatorio.'
        );
    }
  }
  return issues;
};
