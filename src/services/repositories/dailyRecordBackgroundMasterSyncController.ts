import { guardAuthoringSession } from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { MasterSyncEntry } from './contracts/patientMasterContracts';
import { PatientMasterRepository } from './PatientMasterRepository';
import { buildConsolidatedMasterSyncEntries } from './dailyRecordMasterSyncController';

// Session-scoped fingerprints of already-synced patient payloads so repeated saves of the same
// census skip redundant writes. Cleared synchronously whenever the session changes.
const syncedMasterEntryFingerprints = new Map<string, string>();
const pending = new Map<string, { fingerprint: string }>();
onSessionChange(() => {
  pending.clear();
  syncedMasterEntryFingerprints.clear();
});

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
