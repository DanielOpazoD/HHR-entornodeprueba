import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import type { DischargeData, TransferData } from '@/types/domain/movements';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { HospitalizationEvent } from '@/types/domain/patientMaster';
import {
  getActiveDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';
import { collectDailyRecordPatientsForMasterSync } from './dailyRecordClinicalDomainService';
import {
  mergeMasterEntry,
  normalizeMasterPatientRut,
  type MasterSyncEntry,
} from './contracts/patientMasterContracts';

const event = (
  type: 'Ingreso' | 'Egreso' | 'Traslado',
  date: string,
  diagnosis: string,
  bedName: string
): HospitalizationEvent => ({
  id: date + '-' + type.toLowerCase() + '-rt',
  type,
  date,
  diagnosis: diagnosis || 'S/D',
  ...(bedName && { bedName }),
});

export const buildConsolidatedMasterSyncEntries = (record: DailyRecord): MasterSyncEntry[] => {
  const entries = new Map<string, MasterSyncEntry>();
  for (const patient of collectDailyRecordPatientsForMasterSync(record)) {
    const {
      rut,
      patientName,
      birthDate,
      insurance,
      biologicalSex,
      admissionDate,
      pathology,
      bedId,
    } = patient;
    mergeMasterEntry(entries, {
      rut,
      fullName: patientName,
      birthDate,
      forecast: insurance,
      gender: biologicalSex,
      lastClinicalEpisodeId: resolveAccreditedClinicalEpisodeId(patient),
      lastAdmission: admissionDate,
      events: admissionDate ? [event('Ingreso', admissionDate, pathology, bedId)] : [],
    });
  }

  // Only a departure without a bed can supply a missing admission.
  const occupied = new Set(entries.keys());
  const appendExit = (
    movement: DischargeData | TransferData,
    exit: HospitalizationEvent,
    extra: Partial<MasterSyncEntry> = {}
  ) => {
    const rut = normalizeMasterPatientRut(movement.rut);
    if (!rut) return;
    const { patientName, diagnosis, bedName, admissionDate } = movement;
    const events = [exit];
    const entry: MasterSyncEntry = { ...extra, rut, fullName: patientName, events };
    if (admissionDate && !occupied.has(rut)) {
      entry.lastAdmission = admissionDate;
      events.push(event('Ingreso', admissionDate, diagnosis, bedName));
    }
    mergeMasterEntry(entries, entry);
  };
  for (const item of getActiveDischarges(record.discharges)) {
    appendExit(item, event('Egreso', record.date, item.diagnosis, item.bedName), {
      forecast: item.insurance,
      lastDischarge: record.date,
      vitalStatus: item.status === 'Fallecido' ? 'Fallecido' : undefined,
    });
  }
  for (const item of getActiveTransfers(record.transfers)) {
    appendExit(item, {
      ...event('Traslado', record.date, item.diagnosis, item.bedName),
      ...(item.receivingCenter && { receivingCenter: item.receivingCenter }),
    });
  }
  return Array.from(entries.values());
};
