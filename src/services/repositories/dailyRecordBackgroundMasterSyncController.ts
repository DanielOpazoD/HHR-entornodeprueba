import { guardAuthoringSession } from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { MasterSyncEntry } from './contracts/patientMasterContracts';
import { PatientMasterRepository } from './PatientMasterRepository';
import { buildConsolidatedMasterSyncEntries } from './dailyRecordMasterSyncController';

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
