import type { DischargeData, TransferData } from '@/types/domain/movements';
import { HOSPITAL_CAPACITY } from '@/constants/beds';
import { EVACUATION_METHOD_AEROCARDAL } from '@/constants/clinicalMovementConstants';
import type {
  MinsalCalculationOptions,
  MinsalStatistics,
  PatientTraceability,
  SpecialtyStats,
} from '@/types/domain/minsal';
import { isFachEvacuationMethod } from './normalization';
import { summarizeBedOccupancy } from './snapshot';
import { calculateDischargeStayDays } from '@/utils/clinicalDayUtils';
import { createEpisodeAdmissionTracker } from './episodeTracker';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import {
  createMinsalEpisodeExitTracker,
  resolveBedDayAdmissionDate,
  resolveExitDate,
} from './minsalEpisodeTraceability';
import type { DailyRecordMovementState as MinsalDailyRecord } from '@/types/domain/dailyRecordSlices';
import {
  resolveTraceabilityDiagnosis,
  normalizeMovementReportingSnapshot,
} from './movementCompatibility';
import {
  getStatisticalDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';
import { createReportingSpecialtyResolver } from './specialtyReporting';
import { buildCmaStatistics, collectCmaStats, createCmaStatsAccumulator } from './cmaStats';

const createSpecialtyBucket = () => ({
  stayDurations: [] as number[],
  diasOcupadosList: [] as PatientTraceability[],
  egresosList: [] as PatientTraceability[],
  trasladosList: [] as PatientTraceability[],
  aerocardalList: [] as PatientTraceability[],
  fachList: [] as PatientTraceability[],
  fallecidosList: [] as PatientTraceability[],
});
const summarizeStay = (days: number[]) => ({
  promedioDiasEstada: days.length ? days.reduce((sum, d) => sum + d, 0) / days.length : 0,
  promedioDiasEstadaMinima: days.length ? Math.min(...days) : 0,
  promedioDiasEstadaMaxima: days.length ? Math.max(...days) : 0,
});

const resolveEffectiveHospitalCapacity = (options?: MinsalCalculationOptions): number => {
  const capacity = options?.hospitalCapacity;
  return typeof capacity === 'number' && Number.isFinite(capacity) && capacity > 0
    ? capacity
    : HOSPITAL_CAPACITY;
};

/**
 * Filter records by date range
 */
export function filterRecordsByDateRange(
  records: MinsalDailyRecord[],
  startDate: string,
  endDate: string
): MinsalDailyRecord[] {
  return (records || []).filter(r => r.date >= startDate && r.date <= endDate);
}

/**
 * Canonical MINSAL statistics calculator shared by UI and Cloud Functions.
 */
export function calculateMinsalStats(
  records: MinsalDailyRecord[],
  startDate: string,
  endDate: string,
  options: MinsalCalculationOptions = {}
): MinsalStatistics {
  const resolveReportingSpecialty = createReportingSpecialtyResolver(options);
  const hospitalCapacity = resolveEffectiveHospitalCapacity(options);
  const dedupedRecordsByDate = new Map<string, MinsalDailyRecord>();
  for (const record of records || []) {
    dedupedRecordsByDate.set(record.date, record);
  }
  const allOrderedRecords = Array.from(dedupedRecordsByDate.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );
  const orderedRecords = filterRecordsByDateRange(allOrderedRecords, startDate, endDate);
  const episodeTracker = createEpisodeAdmissionTracker();

  const start = new Date(startDate);
  const end = new Date(endDate);
  const calendarDays = Math.max(
    1,
    Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1
  );
  const totalDays = orderedRecords.length;

  let totalDiasCamaDisponibles = 0;
  let totalDiasCamaOcupados = 0;
  let totalEgresosVivos = 0;
  let totalEgresosFallecidos = 0;
  let totalEgresosTraslados = 0;
  const totalStayDurations: number[] = [];

  const specialtyData = new Map<string, ReturnType<typeof createSpecialtyBucket>>();
  const bucketFor = (specialty: string) => {
    let bucket = specialtyData.get(specialty);
    if (!bucket) {
      bucket = createSpecialtyBucket();
      specialtyData.set(specialty, bucket);
    }
    return bucket;
  };
  const cmaAccumulator = createCmaStatsAccumulator();
  const episodeExitTracker = createMinsalEpisodeExitTracker();
  const seenExitKeys = new Set<string>();
  const periodBounds = { startDate, endDate };

  let currentSnapshot = {
    ocupadas: 0,
    bloqueadas: 0,
    disponibles: hospitalCapacity,
    tasaOcupacion: 0,
  };
  let currentDate = '';
  let currentBySpecialty = new Map<string, number>();

  for (const record of allOrderedRecords) {
    const isRecordInRange = record.date >= startDate && record.date <= endDate;
    episodeExitTracker.beginDay(record.date);
    if (isRecordInRange) {
      Object.values(record.beds || {}).forEach(bed => {
        episodeTracker.observeBed(bed, record.date);
      });
    }
    const activeDischarges = getStatisticalDischarges(record.discharges);
    const activeTransfers = getActiveTransfers(record.transfers);

    const sameDayExits = [...activeDischarges, ...activeTransfers];
    if (isRecordInRange) {
      const bySpecialty = new Map<string, number>();
      const snapshot = summarizeBedOccupancy(record.beds, hospitalCapacity, p => {
        const specialtyResolution = resolveReportingSpecialty({ specialty: p.specialty });
        const specialty = specialtyResolution.reportingSpecialty;
        bySpecialty.set(specialty, (bySpecialty.get(specialty) ?? 0) + 1);
        const bedDayRow: PatientTraceability = {
          name: p.patientName,
          rut: p.rut,
          ...(p.documentType ? { documentType: p.documentType } : {}),
          diagnosis: resolveTraceabilityDiagnosis(p.pathology),
          date: record.date,
          bedName: p.bedName,
          admissionDate: resolveBedDayAdmissionDate({
            patient: p,
            trackedAdmissionDate: episodeTracker.resolveAdmissionDate(p, p.admissionDate),
            recordDate: record.date,
            sameDayExits,
          }),
          ...specialtyResolution,
        };
        episodeExitTracker.observeOccupiedBedDay(bedDayRow, p, record.date);
        bucketFor(specialty).diasOcupadosList.push(bedDayRow);
      });
      totalDiasCamaDisponibles += snapshot.disponibles;
      totalDiasCamaOcupados += snapshot.ocupadas;
      // The current panel uses the last occupied day, or the latest day if all are empty.
      if (
        (!currentSnapshot.ocupadas && snapshot.ocupadas) ||
        (record.date > currentDate && (snapshot.ocupadas || !currentSnapshot.ocupadas))
      ) {
        currentSnapshot = snapshot;
        currentDate = record.date;
        currentBySpecialty = bySpecialty;
      }
    }

    const recordExit = (
      movement: DischargeData | TransferData,
      movementKind: 'discharge' | 'transfer'
    ) => {
      const effectiveDate = resolveExitDate(movement, record.date);
      // Always close open bed-day episodes so in-range bed-days retain their real dischargeDate.
      episodeExitTracker.recordExit(movement, record.date);

      if (effectiveDate < startDate || effectiveDate > endDate) {
        return null;
      }
      const accreditedEpisodeId = resolveAccreditedClinicalEpisodeId(movement);
      const dedupKey = accreditedEpisodeId ? `${movementKind}:${accreditedEpisodeId}` : null;
      if (dedupKey && seenExitKeys.has(dedupKey)) {
        return null;
      }
      if (dedupKey) seenExitKeys.add(dedupKey);

      const snapshot = normalizeMovementReportingSnapshot(movement);
      const resolution = resolveReportingSpecialty({
        specialty: snapshot.specialty,
        movementKind,
        movementId: movement.id,
        date: record.date,
      });
      const bucket = bucketFor(resolution.reportingSpecialty);
      const admissionDate = episodeTracker.resolveAdmissionDate(snapshot, snapshot.admissionDate);
      const stay = calculateDischargeStayDays(admissionDate, effectiveDate);
      if (stay !== null) {
        bucket.stayDurations.push(stay);
        totalStayDurations.push(stay);
      }
      const row: PatientTraceability = {
        name: movement.patientName,
        rut: movement.rut,
        diagnosis: snapshot.diagnosis,
        date: effectiveDate,
        bedName: movement.bedName,
        admissionDate,
        dischargeDate: effectiveDate,
        movementKind,
        movementId: movement.id,
        eventTime: movement.time,
        ...resolution,
      };
      bucket.egresosList.push(row);
      return { bucket, row };
    };
    for (const discharge of activeDischarges) {
      const recorded = recordExit(discharge, 'discharge');
      if (!recorded) continue;
      if (discharge.status === 'Fallecido') {
        totalEgresosFallecidos++;
        recorded.bucket.fallecidosList.push(recorded.row);
      } else totalEgresosVivos++;
    }
    for (const transfer of activeTransfers) {
      const recorded = recordExit(transfer, 'transfer');
      if (!recorded) continue;
      totalEgresosTraslados++;
      recorded.bucket.trasladosList.push(recorded.row);
      if (transfer.evacuationMethod === EVACUATION_METHOD_AEROCARDAL)
        recorded.bucket.aerocardalList.push(recorded.row);
      if (isFachEvacuationMethod(transfer.evacuationMethod))
        recorded.bucket.fachList.push(recorded.row);
    }

    collectCmaStats(record, resolveReportingSpecialty, cmaAccumulator, periodBounds);

    episodeExitTracker.flushDayExits();
    if (isRecordInRange) {
      for (const episode of sameDayExits) if (episode.rut) episodeTracker.closeEpisode(episode);
    }
  }

  const egresosTotal = totalEgresosVivos + totalEgresosFallecidos + totalEgresosTraslados;
  const tasaOcupacion =
    totalDiasCamaDisponibles > 0 ? (totalDiasCamaOcupados / totalDiasCamaDisponibles) * 100 : 0;
  const mortalidadHospitalaria =
    egresosTotal > 0 ? (totalEgresosFallecidos / egresosTotal) * 100 : 0;

  const indiceRotacion =
    totalDiasCamaDisponibles > 0 ? (egresosTotal * 30) / totalDiasCamaDisponibles : 0;

  const cma = buildCmaStatistics(cmaAccumulator);

  const porEspecialidad: SpecialtyStats[] = Array.from(specialtyData.entries())
    .map(([specialty, data]) => {
      const egresosEspecialidad = data.egresosList.length;
      const diasOcupados = data.diasOcupadosList.length;
      const fallecidos = data.fallecidosList.length;
      const traslados = data.trasladosList.length;
      return {
        specialty,
        pacientesActuales: currentBySpecialty.get(specialty) ?? 0,
        egresos: egresosEspecialidad - traslados,
        fallecidos,
        diasOcupados,
        contribucionRelativa:
          totalDiasCamaOcupados > 0 ? (diasOcupados / totalDiasCamaOcupados) * 100 : 0,
        tasaMortalidad: egresosEspecialidad ? (fallecidos / egresosEspecialidad) * 100 : 0,
        traslados,
        aerocardal: data.aerocardalList.length,
        fach: data.fachList.length,
        ...summarizeStay(data.stayDurations),
        diasOcupadosList: data.diasOcupadosList,
        egresosList: data.egresosList,
        trasladosList: data.trasladosList,
        aerocardalList: data.aerocardalList,
        fachList: data.fachList,
        fallecidosList: data.fallecidosList,
      };
    })
    .sort((a, b) => b.contribucionRelativa - a.contribucionRelativa);

  return {
    periodStart: startDate,
    periodEnd: endDate,
    totalDays,
    calendarDays,
    diasCamaDisponibles: totalDiasCamaDisponibles,
    diasCamaOcupados: totalDiasCamaOcupados,
    tasaOcupacion: Math.round(tasaOcupacion * 10) / 10,
    ...summarizeStay(totalStayDurations),
    egresosTotal,
    egresosVivos: totalEgresosVivos,
    egresosFallecidos: totalEgresosFallecidos,
    egresosTraslados: totalEgresosTraslados,
    mortalidadHospitalaria: Math.round(mortalidadHospitalaria * 10) / 10,
    indiceRotacion: Math.round(indiceRotacion * 10) / 10,
    pacientesActuales: currentSnapshot.ocupadas,
    camasOcupadas: currentSnapshot.ocupadas,
    camasBloqueadas: currentSnapshot.bloqueadas,
    camasDisponibles: currentSnapshot.disponibles,
    camasLibres: Math.max(0, currentSnapshot.disponibles - currentSnapshot.ocupadas),
    tasaOcupacionActual: currentSnapshot.tasaOcupacion,
    porEspecialidad,
    cma,
  };
}
