import { ensureDbReady } from '@/services/storage/indexeddb/indexedDbCore';
import { getRecordForDateStrict } from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  runExclusiveDailyRecordWrite,
  type DailyRecordWriteLease,
} from './dailyRecordWriteCoordinator';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { isClinicalDerivedLayoutRegression } from '@/services/storage/clinicalDerivedImportGuard';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { saveDetailed } from '@/services/repositories/dailyRecordRepositoryWriteService';
import { assertDailyRecordRepositoryWriteAccepted } from '@/services/repositories/contracts/dailyRecordResults';

export class BackupImportLocalCopyStaleError extends Error {
  readonly committedDates: string[];

  constructor(committedDates: string[], cause?: unknown) {
    super('El respaldo quedó guardado en el servidor, pero no se pudo actualizar la copia local.', {
      cause,
    });
    this.name = 'BackupImportLocalCopyStaleError';
    this.committedDates = committedDates;
  }
}

/** Online-first backup import: locks affected dates and saves each record directly via server authority. */
export const saveBackupImport = async (records: DailyRecord[], sourceDates: string[]) => {
  await ensureDbReady();
  const { session, check } = guardAuthoringSession({
    message: 'La sesión cambió durante la importación.',
  });
  const dates = [...new Set([...sourceDates, ...records.map(record => record.date)])].sort();
  const leases = new Map<string, DailyRecordWriteLease>();
  const lock = async (index: number): Promise<string[]> => {
    const date = dates.at(index);
    if (date)
      return runExclusiveDailyRecordWrite(date, async lease => {
        leases.set(date, lease);
        return lock(index + 1);
      });
    const committedDates: string[] = [];
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i];
      if (!record) continue;
      try {
        check();
        const localRecord = await getRecordForDateStrict(record.date);
        if (isClinicalDerivedLayoutRegression(localRecord, record)) {
          throw new Error('El día local dividido cambió durante la importación.');
        }
        const saved = await saveDetailed(record, record.lastUpdated, {
          authoringSession: session,
          writeOrigin: 'backup_restore',
          dailyRecordWriteLease: leases.get(record.date),
        });
        if (saved.state === 'confirmed') {
          committedDates.push(record.date);
        }
        assertDailyRecordRepositoryWriteAccepted(saved);
        if (!saved.savedHere) throw new Error('No fue posible guardar el respaldo.');
        if (saved.state !== 'confirmed') {
          committedDates.push(record.date);
        }
      } catch (error) {
        const committedSet = new Set(committedDates);
        const remainingFailedDates = records
          .slice(i)
          .map(remaining => remaining.date)
          .filter(remainingDate => !committedSet.has(remainingDate));
        if (committedDates.length === 0) {
          throw error;
        }
        if (remainingFailedDates.length === 0) {
          throw new BackupImportLocalCopyStaleError(committedDates, error);
        }
        return remainingFailedDates;
      }
    }
    return [];
  };
  return lock(0);
};
