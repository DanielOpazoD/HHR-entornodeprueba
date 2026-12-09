/**
 * Patient History Service
 *
 * Retrieves the movement history of a patient across all daily records.
 * Searches by document and type across beds, cribs, discharges, and transfers.
 */

import {
  loadPatientHistoryRecords,
  type PatientHistoryRecord,
  type PatientHistoryLoadOptions,
} from './patientHistoryRecordLoader';
export type { PatientHistoryLoadOptions } from './patientHistoryRecordLoader';
import { BEDS } from '@/constants/beds';
import { diffCalendarDays } from '@/utils/clinicalDateUtils';

// ============================================================================
// Types
// ============================================================================

export type MovementType = 'admission' | 'stay' | 'internal_move' | 'discharge' | 'transfer';

export interface PatientMovement {
  date: string;
  bedId: string;
  bedName: string;
  bedType: string;
  type: MovementType;
  details?: string;
  time?: string;
  clinicalEpisodeId?: string;
}

export interface PatientHistoryResult {
  patientName: string;
  rut: string;
  movements: PatientMovement[];
  totalDays: number;
  firstSeen: string;
  lastSeen: string;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Get bed name from bed ID
 */
function getBedName(bedId: string): string {
  const bed = BEDS.find(b => b.id === bedId);
  return bed?.name || bedId;
}

/**
 * Get bed type from bed ID
 */
function getBedType(bedId: string): string {
  const bed = BEDS.find(b => b.id === bedId);
  return bed?.type || 'MEDIA';
}

export interface PatientHistoryReadResult {
  history: PatientHistoryResult | null;
  source: 'server' | 'local' | 'local-only';
}

export async function getPatientMovementHistoryDetailed(
  rut: string,
  options?: PatientHistoryLoadOptions
): Promise<PatientHistoryReadResult> {
  if (!rut || rut.trim().length < 3) throw new Error('Invalid patient identifier');
  const { records, source } = await loadPatientHistoryRecords(rut, options);
  return { history: collectPatientMovementHistory(rut, records), source };
}

function collectPatientMovementHistory(
  rut: string,
  records: PatientHistoryRecord[]
): PatientHistoryResult | null {
  const allRecords = Object.fromEntries(records.map(record => [record.date, record]));

  // Sort records by date (oldest first for timeline)
  const sortedDates = Object.keys(allRecords).sort();

  const movements: PatientMovement[] = [];
  let patientName = '';
  let lastSeenDate = '';
  let openEpisodeAdmissionDate = '';
  let isEpisodeOpen = false;
  let totalDays = 0;
  const observeStayDay = (date: string, admissionDate?: string) => {
    if (isEpisodeOpen && (!admissionDate || admissionDate === openEpisodeAdmissionDate)) {
      totalDays += Math.max(diffCalendarDays(lastSeenDate, date) ?? 0, 0);
    }
    lastSeenDate = date;
  };

  // We process records to find movements and the latest admission date
  for (const date of sortedDates) {
    const record = allRecords[date];
    if (!record) continue;

    // 1. Check active beds
    for (const { bedId, patient, crib } of record.beds) {
      if (patient) {
        if (!patientName && patient.patientName) patientName = patient.patientName;
        const patientAdmissionDate = patient.admissionDate || date;
        if (patientAdmissionDate) openEpisodeAdmissionDate ||= patientAdmissionDate;
        observeStayDay(date, patient.admissionDate);

        // Movements logic...
        // To keep it simple and accurate, we detect transitions
        const currentMove: PatientMovement = {
          date,
          bedId,
          bedName: getBedName(bedId),
          bedType: getBedType(bedId),
          type: 'stay', // Default
          details: patient.admissionOrigin || undefined,
          time: patient.admissionTime,
          ...(patient.clinicalEpisodeId ? { clinicalEpisodeId: patient.clinicalEpisodeId } : {}),
        };

        // Identify if it's the first time, a new admission, or a bed change.
        const lastMove = movements[movements.length - 1];
        if (
          !lastMove ||
          !isEpisodeOpen ||
          (openEpisodeAdmissionDate && patientAdmissionDate !== openEpisodeAdmissionDate)
        ) {
          currentMove.type = 'admission';
          movements.push(currentMove);
          openEpisodeAdmissionDate = patientAdmissionDate;
          isEpisodeOpen = true;
        } else if (lastMove.bedId !== bedId) {
          currentMove.type = 'internal_move';
          currentMove.details = `Desde cama ${lastMove.bedName}`;
          movements.push(currentMove);
        } else if (patient.clinicalEpisodeId && !lastMove.clinicalEpisodeId) {
          lastMove.clinicalEpisodeId = patient.clinicalEpisodeId;
        }
      }

      // Check clinical crib
      if (crib) {
        if (!patientName && crib.patientName) patientName = crib.patientName;
        const cribAdmissionDate = crib.admissionDate || date;
        if (cribAdmissionDate) openEpisodeAdmissionDate ||= cribAdmissionDate;
        observeStayDay(date, crib.admissionDate);

        const cribBedId = `${bedId}-cuna`;
        const lastMove = movements[movements.length - 1];

        if (
          !lastMove ||
          !isEpisodeOpen ||
          (openEpisodeAdmissionDate && cribAdmissionDate !== openEpisodeAdmissionDate)
        ) {
          movements.push({
            date,
            bedId: cribBedId,
            bedName: `Cuna (${getBedName(bedId)})`,
            bedType: 'CUNA',
            type: 'admission',
            ...(crib.clinicalEpisodeId ? { clinicalEpisodeId: crib.clinicalEpisodeId } : {}),
          });
          openEpisodeAdmissionDate = cribAdmissionDate;
          isEpisodeOpen = true;
        } else if (lastMove.bedId !== cribBedId) {
          movements.push({
            date,
            bedId: cribBedId,
            bedName: `Cuna (${getBedName(bedId)})`,
            bedType: 'CUNA',
            type: 'internal_move',
            details: `Desde cama ${lastMove.bedName}`,
            ...(crib.clinicalEpisodeId ? { clinicalEpisodeId: crib.clinicalEpisodeId } : {}),
          });
        } else if (crib.clinicalEpisodeId && !lastMove.clinicalEpisodeId) {
          lastMove.clinicalEpisodeId = crib.clinicalEpisodeId;
        }
      }
    }

    // 2. Check discharges/transfers (these end a session)
    for (const discharge of record.discharges) {
      observeStayDay(date);
      movements.push({
        date,
        bedId: discharge.bedId,
        bedName: discharge.bedName,
        bedType: discharge.bedType,
        type: 'discharge',
        details: discharge.status === 'Fallecido' ? 'Fallecimiento' : discharge.dischargeType,
        time: discharge.time,
        ...(discharge.clinicalEpisodeId ? { clinicalEpisodeId: discharge.clinicalEpisodeId } : {}),
      });
      isEpisodeOpen = false;
      openEpisodeAdmissionDate = '';
    }

    for (const transfer of record.transfers) {
      observeStayDay(date);
      movements.push({
        date,
        bedId: transfer.bedId,
        bedName: transfer.bedName,
        bedType: transfer.bedType,
        type: 'transfer',
        details: `${transfer.evacuationMethod} → ${transfer.receivingCenter}`,
        time: transfer.time,
        ...(transfer.clinicalEpisodeId ? { clinicalEpisodeId: transfer.clinicalEpisodeId } : {}),
      });
      isEpisodeOpen = false;
      openEpisodeAdmissionDate = '';
    }
  }

  const firstMovement = movements[0];
  if (!firstMovement) return null;

  const firstSeenDate = firstMovement.date;

  return {
    patientName: patientName || 'Paciente',
    rut,
    movements,
    totalDays,
    firstSeen: firstSeenDate,
    lastSeen: lastSeenDate,
  };
}
