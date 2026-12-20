import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import {
  getActiveDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeData, TransferData } from '@/types/domain/movements';
import type { HospitalizationEvent } from '@/types/domain/patientMaster';
import {
  mergeMasterEntry,
  normalizeMasterPatientRut,
  type MasterSyncEntry,
} from './contracts/patientMasterContracts';
import { collectIdentifiedPatients } from './dailyRecordClinicalDomainService';
import { PatientMasterRepository } from './PatientMasterRepository';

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
  for (const { patient } of collectIdentifiedPatients(record)) {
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

// An identical payload is skipped both while pending and after confirmation.
// Object identity distinguishes a retry from an earlier attempt with the same data.
const latest = new Map<string, { fingerprint: string }>();
onSessionChange(() => latest.clear());

export const syncPatientsToMasterInBackground = (record: DailyRecord): void => {
  const { isCurrent } = guardAuthoringSession();
  setTimeout(async () => {
    if (!isCurrent()) return;
    const changed: Array<{ entry: MasterSyncEntry; attempt: { fingerprint: string } }> = [];
    try {
      for (const entry of buildConsolidatedMasterSyncEntries(record)) {
        const fingerprint = JSON.stringify(entry);
        if (latest.get(entry.rut)?.fingerprint === fingerprint) continue;
        const attempt = { fingerprint };
        latest.set(entry.rut, attempt);
        changed.push({ entry, attempt });
      }
      if (changed.length && isCurrent()) {
        await PatientMasterRepository.batchSyncMasterEntries(changed.map(item => item.entry));
        if (isCurrent()) return;
      }
    } catch {
      // The next save retries only unconfirmed entries.
    }
    for (const { entry, attempt } of changed) {
      if (latest.get(entry.rut) === attempt) latest.delete(entry.rut);
    }
  }, 1000);
};
