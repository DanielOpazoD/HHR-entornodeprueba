import type { Specialty } from '@/types/domain/patientClassification';
import type { CmaStatistics, PatientTraceability } from '@/types/domain/minsal';
import type { DailyRecordMovementState as MinsalDailyRecord } from '@/types/domain/dailyRecordSlices';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { getActiveCma } from '@/domain/movements/movementTombstonePolicy';
import { resolveExitDate } from './minsalEpisodeTraceability';
import { type createReportingSpecialtyResolver } from './specialtyReporting';

type CmaBucket = {
  total: number;
  cirugiaMayorAmbulatoria: number;
  procedimientoMedicoAmbulatorio: number;
  pacientesList: PatientTraceability[];
};

export type CmaStatsAccumulator = {
  cmaData: Map<string, CmaBucket>;
  cmaPatientsList: PatientTraceability[];
  seenIds: Set<string>;
};

const createCmaBucket = (): CmaBucket => ({
  total: 0,
  cirugiaMayorAmbulatoria: 0,
  procedimientoMedicoAmbulatorio: 0,
  pacientesList: [],
});

export const createCmaStatsAccumulator = (): CmaStatsAccumulator => ({
  cmaData: new Map<string, CmaBucket>(),
  cmaPatientsList: [],
  seenIds: new Set<string>(),
});

export const collectCmaStats = (
  record: MinsalDailyRecord,
  resolveReportingSpecialty: ReturnType<typeof createReportingSpecialtyResolver>,
  accumulator: CmaStatsAccumulator,
  period?: { startDate: string; endDate: string }
): void => {
  getActiveCma(record.cma).forEach(item => {
    const effectiveDate = resolveExitDate(item, record.date);
    if (period && (effectiveDate < period.startDate || effectiveDate > period.endDate)) {
      return;
    }
    const accreditedEpisodeId = resolveAccreditedClinicalEpisodeId(item);
    const dedupKey = accreditedEpisodeId ? `cma:${accreditedEpisodeId}` : null;
    if (dedupKey && accumulator.seenIds.has(dedupKey)) return;
    if (dedupKey) accumulator.seenIds.add(dedupKey);

    const specialtyResolution = resolveReportingSpecialty({
      specialty: item.specialty,
      movementKind: 'cma',
      movementId: item.id,
      date: record.date,
    });
    const specialty = specialtyResolution.reportingSpecialty;
    const existing = accumulator.cmaData.get(specialty) || createCmaBucket();
    const isCma = item.interventionType === 'Cirugía Mayor Ambulatoria';
    const traceData: PatientTraceability = {
      name: item.patientName,
      rut: item.rut,
      diagnosis: item.diagnosis?.trim() || undefined,
      date: effectiveDate,
      bedName: item.bedName,
      dischargeDate: effectiveDate,
      movementKind: 'cma',
      movementId: item.id,
      interventionType: item.interventionType,
      eventTime: item.dischargeTime,
      ...specialtyResolution,
    };

    existing.total++;
    if (isCma) {
      existing.cirugiaMayorAmbulatoria++;
    } else {
      existing.procedimientoMedicoAmbulatorio++;
    }
    existing.pacientesList.push(traceData);
    accumulator.cmaPatientsList.push(traceData);
    accumulator.cmaData.set(specialty, existing);
  });
};

export const buildCmaStatistics = (accumulator: CmaStatsAccumulator): CmaStatistics => {
  const buckets = Array.from(accumulator.cmaData.values());
  return {
    total: accumulator.cmaPatientsList.length,
    cirugiaMayorAmbulatoria: buckets.reduce((sum, item) => sum + item.cirugiaMayorAmbulatoria, 0),
    procedimientoMedicoAmbulatorio: buckets.reduce(
      (sum, item) => sum + item.procedimientoMedicoAmbulatorio,
      0
    ),
    porEspecialidad: Array.from(accumulator.cmaData.entries())
      .map(([specialty, data]) => ({
        specialty: specialty as Specialty,
        total: data.total,
        cirugiaMayorAmbulatoria: data.cirugiaMayorAmbulatoria,
        procedimientoMedicoAmbulatorio: data.procedimientoMedicoAmbulatorio,
        pacientesList: data.pacientesList,
      }))
      .sort((a, b) => b.total - a.total || String(a.specialty).localeCompare(String(b.specialty))),
    pacientesList: accumulator.cmaPatientsList,
  };
};
