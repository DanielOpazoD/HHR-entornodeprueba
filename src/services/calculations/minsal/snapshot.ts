import type { PatientData } from '@/types/domain/patient';

import { BEDS, HOSPITAL_CAPACITY } from '@/constants/beds';
import type { DailyStatsSnapshot } from '@/types/domain/minsal';
import type { DailyRecordMovementState as MinsalDailyRecord } from '@/types/domain/dailyRecordSlices';
import {
  getStatisticalDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';
import { resolveExitDate } from './minsalEpisodeTraceability';

export function summarizeBedOccupancy(
  beds: Record<string, PatientData> | undefined,
  capacity: number,
  onOccupied?: (patient: PatientData) => void
) {
  let ocupadas = 0,
    bloqueadas = 0;
  for (const bed of BEDS) {
    const patient = beds?.[bed.id];
    if (patient?.isBlocked) bloqueadas++;
    // Healthy newborn cribs (`bedMode === 'Cuna'`) do not consume installed hospital bed occupancy;
    // hospitalized newborns moved to a Médico-Quirúrgico bed (`bedMode === 'Cama'`) do count.
    else if (patient?.patientName?.trim() && patient.bedMode !== 'Cuna') {
      ocupadas++;
      onOccupied?.(patient);
    }
  }
  const disponibles = capacity - bloqueadas;
  const tasaOcupacion = disponibles > 0 ? (ocupadas / disponibles) * 100 : 0;
  return { ocupadas, disponibles, bloqueadas, tasaOcupacion: Math.round(tasaOcupacion * 10) / 10 };
}

export function calculateDailySnapshot(
  record: MinsalDailyRecord,
  hospitalCapacity: number = HOSPITAL_CAPACITY
): DailyStatsSnapshot {
  const discharges = getStatisticalDischarges(record.discharges).filter(
    discharge => resolveExitDate(discharge, record.date) === record.date
  );
  const transfers = getActiveTransfers(record.transfers).filter(
    transfer => resolveExitDate(transfer, record.date) === record.date
  );
  const fallecidos = discharges.filter(d => d.status === 'Fallecido').length;
  const egresos = discharges.length + transfers.length;

  const { ocupadas, disponibles, bloqueadas, tasaOcupacion } = summarizeBedOccupancy(
    record.beds,
    hospitalCapacity
  );
  return {
    date: record.date,
    ocupadas,
    disponibles,
    bloqueadas,
    egresos,
    fallecidos,
    tasaOcupacion,
  };
}
