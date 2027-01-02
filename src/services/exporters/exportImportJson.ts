import {
  BackupImportLocalCopyStaleError,
  saveBackupImport,
} from '@/services/repositories/dailyRecordBackupImportWriteService';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { getRecordForDateStrict } from '@/services/storage/indexeddb/indexedDbRecordService';
import { hasStructuralRepairs, parseDailyRecordWithDefaultsReport } from '@/schemas/zodSchemas';
import { CLINICAL_DERIVED_BACKUP_SECTION } from '@/constants/clinicalDerived';
import { createScopedLogger } from '@/services/utils/loggerScope';

const jsonImportLogger = createScopedLogger('JsonImport');
import { isClinicalDerivedLayoutRegression } from '@/services/storage/clinicalDerivedImportGuard';
import { loadClinicalDerivedDayRestore } from '@/services/exporters/clinicalDerivedBackupSection';

export interface JsonImportResult {
  success: boolean;
  pendingDates?: string[];
  outcome: 'clean' | 'repaired' | 'partial' | 'blocked';
  importedCount: number;
  repairedCount: number;
  skippedEntries: string[];
  /**
   * Imported split days whose per-episode data (vitals history, Rayen checkpoint) did not come
   * back; such an import is `partial`. Absent when there are none.
   */
  clinicalDerivedIncompleteDates?: string[];
}

const readFileAsText = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = event => resolve((event.target?.result as string) || '');
    reader.onerror = () => reject(new Error('No se pudo leer el archivo.'));
    reader.readAsText(file);
  });

const parseImportPayload = (text: string): Record<string, unknown> => {
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('El archivo JSON debe contener un objeto de registros por fecha.');
  }
  return parsed as Record<string, unknown>;
};

export const importDataJSONDetailed = async (file: File): Promise<JsonImportResult> => {
  try {
    const text = await readFileAsText(file);
    const payload = parseImportPayload(text);

    const importedRecords: DailyRecord[] = [];
    const skippedEntries: string[] = [];
    const repairedDates = new Set<string>();
    const clinicalDerivedSection = payload[CLINICAL_DERIVED_BACKUP_SECTION];

    Object.entries(payload).forEach(([key, value]) => {
      // The episode documents of split days are not a day: they go back into their days below.
      if (key === CLINICAL_DERIVED_BACKUP_SECTION) return;
      // Anything else that is not a date is not a day, however well it parses with defaults.
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) {
        skippedEntries.push(key);
        return;
      }
      try {
        const parsed = parseDailyRecordWithDefaultsReport(value, key);
        importedRecords.push(parsed.record);

        if (hasStructuralRepairs(parsed.report)) {
          repairedDates.add(key);
        }
      } catch (_error) {
        skippedEntries.push(key);
      }
    });

    // A local split day is never replaced by a copy that is not newer and lost (or changed) its
    // marker (D10). Such a date, or one whose local copy cannot be read, is reported as skipped.
    const acceptedRecords: DailyRecord[] = [];
    for (const record of importedRecords) {
      const local = await getRecordForDateStrict(record.date).catch((error: unknown) => {
        jsonImportLogger.warn(`JSON import could not read the local day ${record.date}`, error);
        return undefined;
      });
      if (local === undefined || isClinicalDerivedLayoutRegression(local, record)) {
        skippedEntries.push(record.date);
      } else {
        acceptedRecords.push(record);
      }
    }

    if (acceptedRecords.length === 0) {
      return {
        success: false,
        outcome: 'blocked',
        importedCount: 0,
        repairedCount: 0,
        skippedEntries,
      };
    }

    // Each split day gets its episodes' vitals history and Rayen checkpoint back, embedded where
    // each episode lives; only the server writes episode documents.
    const restoreClinicalDerivedDay = await loadClinicalDerivedDayRestore(clinicalDerivedSection);
    const clinicalDerivedIncompleteDates: string[] = [];
    const restoredRecords = acceptedRecords.map(record => {
      const restore = restoreClinicalDerivedDay(record);
      if (restore.kind === 'absent') return record;
      if (restore.kind === 'incomplete') clinicalDerivedIncompleteDates.push(record.date);
      return restore.record;
    });

    let pendingDates: string[];
    try {
      pendingDates = await saveBackupImport(
        restoredRecords,
        Object.keys(payload).filter(key => /^\d{4}-\d{2}-\d{2}$/.test(key))
      );
    } catch (error) {
      if (error instanceof BackupImportLocalCopyStaleError) {
        const committedSet = new Set(error.committedDates);
        const committedIncompleteDates = clinicalDerivedIncompleteDates.filter(date =>
          committedSet.has(date)
        );
        return {
          success: true,
          outcome: 'partial',
          importedCount: error.committedDates.length,
          repairedCount: error.committedDates.filter(date => repairedDates.has(date)).length,
          skippedEntries,
          ...(committedIncompleteDates.length > 0
            ? { clinicalDerivedIncompleteDates: committedIncompleteDates }
            : {}),
        };
      }
      throw error;
    }
    const pendingDateSet = new Set(pendingDates);
    const committedRecords = acceptedRecords.filter(record => !pendingDateSet.has(record.date));
    const committedRepairedCount = committedRecords.filter(record =>
      repairedDates.has(record.date)
    ).length;
    const committedIncompleteDates = clinicalDerivedIncompleteDates.filter(
      date => !pendingDateSet.has(date)
    );
    if (pendingDates.length) {
      if (committedRecords.length > 0) {
        return {
          success: true,
          outcome: 'partial',
          importedCount: committedRecords.length,
          repairedCount: committedRepairedCount,
          skippedEntries: [...skippedEntries, ...pendingDates],
          pendingDates,
          ...(committedIncompleteDates.length > 0
            ? { clinicalDerivedIncompleteDates: committedIncompleteDates }
            : {}),
        };
      }
      return {
        success: false,
        outcome: 'blocked',
        importedCount: 0,
        repairedCount: 0,
        skippedEntries,
        pendingDates,
      };
    }

    const outcome =
      skippedEntries.length > 0 || committedIncompleteDates.length > 0
        ? 'partial'
        : committedRepairedCount > 0
          ? 'repaired'
          : 'clean';
    return {
      success: true,
      outcome,
      importedCount: committedRecords.length,
      repairedCount: committedRepairedCount,
      skippedEntries,
      ...(committedIncompleteDates.length > 0
        ? { clinicalDerivedIncompleteDates: committedIncompleteDates }
        : {}),
    };
  } catch (error) {
    jsonImportLogger.error('JSON import failed', error);
    // No raw alert: the caller maps this to ApplicationOutcome 'failed'
    // and presents the message through useNotification.
    return {
      success: false,
      outcome: 'blocked',
      importedCount: 0,
      repairedCount: 0,
      skippedEntries: [],
    };
  }
};
