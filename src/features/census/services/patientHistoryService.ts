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
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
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
  admissionDate?: string;
  lastSeenDate?: string;
}

export interface PatientHistoryResult {
  patientName: string;
  rut: string;
  movements: PatientMovement[];
  totalDays: number;
  firstSeen: string;
  lastSeen: string;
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

type StayIdentity = Pick<PatientMovement, 'clinicalEpisodeId' | 'admissionDate'>;
const differentStay = (a: StayIdentity, b: StayIdentity): boolean =>
  a.clinicalEpisodeId && b.clinicalEpisodeId
    ? a.clinicalEpisodeId !== b.clinicalEpisodeId
    : Boolean(a.admissionDate && b.admissionDate && a.admissionDate !== b.admissionDate);

function collectPatientMovementHistory(
  rut: string,
  records: PatientHistoryRecord[]
): PatientHistoryResult | null {
  const byDate = new Map(records.map(record => [record.date, record]));
  const movements: PatientMovement[] = [];
  let lastSeen = '';
  let patientName = '';
  let totalDays = 0;
  let active: PatientMovement | undefined;
  let lastBed: PatientMovement | undefined;

  const observe = (date: string) => {
    if (!active) return;
    totalDays += Math.max(diffCalendarDays(active.lastSeenDate || active.date, date) ?? 0, 0);
    active.lastSeenDate = date;
  };

  for (const [date, record] of [...byDate].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!record.beds.length && !record.discharges.length && !record.transfers.length) continue;
    const exits: PatientMovement[] = [];
    for (const { status, dischargeType, ...m } of record.discharges) {
      exits.push({
        ...m,
        date,
        type: 'discharge',
        details: status === 'Fallecido' ? 'Fallecimiento' : dischargeType,
        clinicalEpisodeId: resolveAccreditedClinicalEpisodeId(m),
      });
    }
    for (const { evacuationMethod, receivingCenter, ...m } of record.transfers) {
      exits.push({
        ...m,
        date,
        type: 'transfer',
        details: `${evacuationMethod} → ${receivingCenter}`,
        clinicalEpisodeId: resolveAccreditedClinicalEpisodeId(m),
      });
    }
    const close = (exit: PatientMovement) => {
      if (active && !differentStay(active, exit)) {
        observe(date);
        active.admissionDate ||= exit.admissionDate;
        exit.clinicalEpisodeId ||= active.clinicalEpisodeId;
        active = undefined;
      }
      movements.push(exit);
      lastSeen = date;
    };

    for (const { bedId, patient, crib } of record.beds) {
      for (const person of [patient, crib]) {
        if (!person) continue;
        lastSeen = date;
        patientName ||= person.patientName;
        const clinicalEpisodeId = resolveAccreditedClinicalEpisodeId(person);
        const admissionDate = person.admissionDate || undefined;
        const next = { clinicalEpisodeId, admissionDate };
        if (active && differentStay(active, next)) {
          // The census may already show the readmission on the day the first stay ended.
          const previous = active;
          const index = exits.findIndex(exit => {
            if (differentStay(previous, exit)) return false;
            if (differentStay(next, exit)) return true;
            // Only use time to break a tie when the exit has no episode information.
            return (
              !exit.clinicalEpisodeId &&
              !exit.admissionDate &&
              admissionDate === date &&
              exit.time &&
              person.admissionTime &&
              exit.time < person.admissionTime
            );
          });
          if (index >= 0) exits.splice(index, 1).forEach(close);
          active = undefined;
        }
        const isCrib = person === crib;
        const id = isCrib ? `${bedId}-cuna` : bedId;
        if (active) {
          active.clinicalEpisodeId ||= clinicalEpisodeId;
          active.admissionDate ||= admissionDate;
          observe(date);
          if (lastBed?.bedId === id) continue;
        }
        const bed = BEDS.find(b => b.id === bedId);
        const name = bed?.name || bedId;
        const move: PatientMovement = {
          ...next,
          date,
          bedId: id,
          bedName: isCrib ? `Cuna (${name})` : name,
          bedType: isCrib ? 'CUNA' : bed?.type || 'MEDIA',
          type: active ? 'internal_move' : 'admission',
          details: active ? `Desde cama ${lastBed?.bedName}` : person.admissionOrigin || undefined,
          time: person.admissionTime,
        };
        movements.push(move);
        lastBed = move;
        active ||= move;
      }
    }
    exits.forEach(close);
  }
  const firstSeen = movements[0]?.date;
  return firstSeen
    ? { patientName: patientName || 'Paciente', rut, movements, totalDays, firstSeen, lastSeen }
    : null;
}
