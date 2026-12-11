import { guardAuthoringSession } from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { HospitalizationEvent } from '@/types/domain/patientMaster';
import { PatientMasterRepository } from '@/services/repositories/PatientMasterRepository';
import { collectDailyRecordPatientsForMasterSync } from '@/services/repositories/dailyRecordClinicalDomainService';
import {
  buildAdmissionHospitalizationSyncPlan,
  buildDischargeHospitalizationSyncPlan,
  buildPatientMasterSeed,
  buildTransferHospitalizationSyncPlan,
} from '@/services/repositories/dailyRecordMasterSyncController';
import {
  getActiveDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';

type HospitalizationAppendPayload = {
  patient: {
    rut: string;
    fullName: string;
    birthDate?: string;
    forecast?: string;
    gender?: string;
  };
  event: HospitalizationEvent;
  extra?: {
    lastAdmission?: string;
    lastDischarge?: string;
    vitalStatus?: 'Vivo' | 'Fallecido';
  };
};

type HospitalizationSyncPlan = {
  appendPayload: HospitalizationAppendPayload;
  admissionBackfillPayload?: HospitalizationAppendPayload | null;
};

export interface ConsolidatedMasterSyncEntry {
  rut: string;
  fullName: string;
  birthDate?: string;
  forecast?: string;
  gender?: string;
  lastClinicalEpisodeId?: string;
  lastAdmission?: string;
  lastDischarge?: string;
  vitalStatus?: 'Vivo' | 'Fallecido';
  events: HospitalizationEvent[];
}

// Session-scoped fingerprints of already-synced patient payloads so repeated saves of the same
// census skip redundant writes. Cleared synchronously whenever the session changes.
const syncedMasterEntryFingerprints = new Map<string, string>();
onSessionChange(() => {
  syncedMasterEntryFingerprints.clear();
});

const mergePayloadIntoEntry = (
  entriesByRut: Map<string, ConsolidatedMasterSyncEntry>,
  payload: HospitalizationAppendPayload
): void => {
  const rut = payload.patient.rut;
  if (!rut) return;
  const current = entriesByRut.get(rut) ?? {
    rut,
    fullName: payload.patient.fullName,
    events: [],
  };
  current.fullName = payload.patient.fullName || current.fullName;
  if (payload.patient.birthDate) current.birthDate = payload.patient.birthDate;
  if (payload.patient.forecast) current.forecast = payload.patient.forecast;
  if (payload.patient.gender) current.gender = payload.patient.gender;
  if (payload.extra?.lastAdmission) current.lastAdmission = payload.extra.lastAdmission;
  if (payload.extra?.lastDischarge) current.lastDischarge = payload.extra.lastDischarge;
  if (payload.extra?.vitalStatus) current.vitalStatus = payload.extra.vitalStatus;
  current.events.push(payload.event);
  entriesByRut.set(rut, current);
};

const mergeSyncPlanIntoEntries = (
  entriesByRut: Map<string, ConsolidatedMasterSyncEntry>,
  syncPlan: HospitalizationSyncPlan | null
): void => {
  if (!syncPlan) return;
  mergePayloadIntoEntry(entriesByRut, syncPlan.appendPayload);
  if (syncPlan.admissionBackfillPayload) {
    mergePayloadIntoEntry(entriesByRut, syncPlan.admissionBackfillPayload);
  }
};

const buildConsolidatedMasterSyncEntries = (record: DailyRecord): ConsolidatedMasterSyncEntry[] => {
  const entriesByRut = new Map<string, ConsolidatedMasterSyncEntry>();
  const patientsToSync = collectDailyRecordPatientsForMasterSync(record);
  const bedPatientRuts = new Set(patientsToSync.map(p => p.rut));

  for (const patient of patientsToSync) {
    const seed = buildPatientMasterSeed({
      rut: patient.rut!,
      fullName: patient.patientName!,
      birthDate: patient.birthDate,
      forecast: patient.insurance,
      gender: patient.biologicalSex,
      // Capture the Rayen encId from the active census on every save, so a late-arriving id
      // (synced after admission) is still recorded before the patient is discharged.
      clinicalEpisodeId: patient.clinicalEpisodeId,
    });
    const current = entriesByRut.get(seed.rut) ?? {
      rut: seed.rut,
      fullName: seed.fullName,
      events: [],
    };
    current.fullName = seed.fullName || current.fullName;
    if (seed.birthDate) current.birthDate = seed.birthDate;
    if (seed.forecast) current.forecast = seed.forecast;
    if (seed.gender) current.gender = seed.gender;
    if (seed.lastClinicalEpisodeId) current.lastClinicalEpisodeId = seed.lastClinicalEpisodeId;
    entriesByRut.set(seed.rut, current);

    mergeSyncPlanIntoEntries(entriesByRut, buildAdmissionHospitalizationSyncPlan(patient));
  }

  for (const discharge of getActiveDischarges(record.discharges)) {
    mergeSyncPlanIntoEntries(
      entriesByRut,
      buildDischargeHospitalizationSyncPlan({
        existingBedPatientRuts: bedPatientRuts,
        recordDate: record.date,
        discharge,
      })
    );
  }

  for (const transfer of getActiveTransfers(record.transfers)) {
    mergeSyncPlanIntoEntries(
      entriesByRut,
      buildTransferHospitalizationSyncPlan({
        existingBedPatientRuts: bedPatientRuts,
        recordDate: record.date,
        transfer,
      })
    );
  }

  return Array.from(entriesByRut.values());
};

const computeEntryFingerprint = (entry: ConsolidatedMasterSyncEntry): string =>
  JSON.stringify(entry);

/**
 * Real-time sync of patient master index when a daily record is saved.
 *
 * Runs in the background (non-blocking, fire-and-forget) in a single deduplicated Firestore
 * writeBatch per save (instead of serial per-patient writes) and syncs:
 *  1. Demographics for patients currently in beds
 *  2. Ingreso events for patients in beds
 *  3. Egreso events from discharges
 *  4. Traslado events from transfers
 */
export const syncPatientsToMasterInBackground = (record: DailyRecord): void => {
  const { isCurrent: isCurrentSession } = guardAuthoringSession();

  setTimeout(async () => {
    try {
      if (!isCurrentSession()) return;
      const entries = buildConsolidatedMasterSyncEntries(record);
      const changedEntries: Array<{ entry: ConsolidatedMasterSyncEntry; fingerprint: string }> = [];

      for (const entry of entries) {
        const fingerprint = computeEntryFingerprint(entry);
        if (syncedMasterEntryFingerprints.get(entry.rut) !== fingerprint) {
          changedEntries.push({ entry, fingerprint });
        }
      }

      if (
        changedEntries.length === 0 ||
        !isCurrentSession() ||
        typeof PatientMasterRepository.batchSyncMasterEntries !== 'function'
      ) {
        return;
      }

      await PatientMasterRepository.batchSyncMasterEntries(changedEntries.map(item => item.entry));

      if (!isCurrentSession()) return;
      for (const { entry, fingerprint } of changedEntries) {
        syncedMasterEntryFingerprints.set(entry.rut, fingerprint);
      }
    } catch {
      // intentionally ignored (non-critical background sync)
    }
  }, 1000);
};
