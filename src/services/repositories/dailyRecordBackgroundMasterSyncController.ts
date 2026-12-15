import { guardAuthoringSession } from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import type { HospitalizationEvent } from '@/types/domain/patientMaster';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { mergeMasterEntry, type MasterSyncEntry } from './contracts/patientMasterContracts';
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
  patient: MasterSyncEntry;
  event: HospitalizationEvent;
  extra?: Pick<MasterSyncEntry, 'lastAdmission' | 'lastDischarge' | 'vitalStatus'>;
};

type HospitalizationSyncPlan = {
  appendPayload: HospitalizationAppendPayload;
  admissionBackfillPayload?: HospitalizationAppendPayload | null;
};

// Session-scoped fingerprints of already-synced patient payloads so repeated saves of the same
// census skip redundant writes. Cleared synchronously whenever the session changes.
const syncedMasterEntryFingerprints = new Map<string, string>();
const pending = new Map<string, { fingerprint: string }>();
onSessionChange(() => {
  pending.clear();
  syncedMasterEntryFingerprints.clear();
});

const mergeSyncPlanIntoEntries = (
  entries: Map<string, MasterSyncEntry>,
  plan: HospitalizationSyncPlan | null
) => {
  if (!plan) return;
  for (const payload of [plan.appendPayload, plan.admissionBackfillPayload]) {
    if (payload)
      mergeMasterEntry(entries, { ...payload.patient, ...payload.extra, events: [payload.event] });
  }
};

const buildConsolidatedMasterSyncEntries = (record: DailyRecord): MasterSyncEntry[] => {
  const entriesByRut = new Map<string, MasterSyncEntry>();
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
    mergeMasterEntry(entriesByRut, seed);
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

// Only the latest attempt for each patient can confirm a write. An older completion
// cannot hide a reversion made while the intermediate value was still in flight.
export const syncPatientsToMasterInBackground = (record: DailyRecord): void => {
  const { isCurrent } = guardAuthoringSession();
  setTimeout(async () => {
    if (!isCurrent()) return;
    let committed = false;
    const changed: Array<{ entry: MasterSyncEntry; fingerprint: string }> = [];
    try {
      for (const entry of buildConsolidatedMasterSyncEntries(record)) {
        const fingerprint = JSON.stringify(entry);
        if (
          (pending.get(entry.rut)?.fingerprint ?? syncedMasterEntryFingerprints.get(entry.rut)) ===
          fingerprint
        )
          continue;
        const attempt = { entry, fingerprint };
        pending.set(entry.rut, attempt);
        syncedMasterEntryFingerprints.delete(entry.rut);
        changed.push(attempt);
      }
      if (!changed.length || !isCurrent()) return;
      await PatientMasterRepository.batchSyncMasterEntries(changed.map(item => item.entry));
      committed = isCurrent();
    } catch {
      // The next save retries entries without a confirmed write.
    } finally {
      for (const attempt of changed) {
        const rut = attempt.entry.rut;
        if (pending.get(rut) !== attempt) continue;
        pending.delete(rut);
        if (committed) syncedMasterEntryFingerprints.set(rut, attempt.fingerprint);
      }
    }
  }, 1000);
};
