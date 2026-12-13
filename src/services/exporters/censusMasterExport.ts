/**
 * Census Master Export Service
 * Generates a multi-sheet Excel file with one sheet per day of the month.
 * Uses the shared workbook builder to keep the email attachment and manual download in sync.
 *
 * NOTE: Password encryption only works for email attachments.
 * Manual downloads are NOT encrypted because xlsx-populate doesn't work in browsers.
 */

import { guardAuthoringSession } from '@/services/session/authoringSession';
import { missingCensusDates } from '@/shared/census/censusMonthCoverage';
import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';
import { MONTH_NAMES } from '@/constants/export';
import { getRecordsForMonth } from '@/services/storage/indexeddb/indexedDbRecordService';
import { getMonthRecordsFromFirestore } from '../storage/firestore';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { buildCensusMasterBinary, getCensusMasterFilename } from './censusMasterWorkbook';
import { validateExcelExport, XLSX_MIME_TYPE } from '../../utils/excelValidation';
import { createScopedLogger } from '@/services/utils/loggerScope';

const censusMasterExportLogger = createScopedLogger('CensusMasterExport');
import { isE2ERuntimeEnabled, recordE2EDownloadArtifact } from '@/shared/runtime/e2eRuntime';
import { downloadBlob } from '@/utils/downloadBlob';

/**
 * Outcome of the Census Master export. Services do not render UI: failure
 * variants carry a userSafeMessage the caller presents via useNotification.
 *  - success:  workbook validated and download triggered
 *  - no_data:  nothing to export for the requested range
 *  - failed:   validation rejected the generated workbook OR the data
 *              fetch / generation pipeline threw
 */
export type CensusMasterExportOutcome =
  | { outcome: 'success'; filename: string; byteLength: number; warning?: string }
  | { outcome: 'no_data'; userSafeMessage: string }
  | { outcome: 'failed'; userSafeMessage: string; reason: string };

/**
 * Generate and download the Census Master Excel file for a given month.
 * Fetches data from Firestore if available, otherwise falls back to local records.
 * Creates one worksheet per day that has data, from the first day up to the selected day.
 *
 * NOTE: This download is NOT password-protected. Only email attachments are encrypted.
 *
 * @param year - Year (e.g., 2025)
 * @param month - Month (0-indexed, e.g., 11 for December)
 * @param selectedDay - Day of the month to use as the limit (e.g., 10 means include days 1-10)
 */
export const generateCensusMasterExcel = async (
  year: number,
  month: number,
  selectedDay: number,
  isCurrent: () => boolean = () => true
): Promise<CensusMasterExportOutcome> => {
  const limitDateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(selectedDay).padStart(2, '0')}`;

  const session = guardAuthoringSession();
  const check = () => {
    session.check();
    if (!isCurrent()) throw new Error('Cambió la selección del censo.');
  };
  let local = !isFirestoreEnabled();
  let allMonthRecords: CensusExportRecord[] = [];

  try {
    check();
    if (!local) {
      try {
        allMonthRecords = await getMonthRecordsFromFirestore(year, month, limitDateStr);
        local = !allMonthRecords.length && isE2ERuntimeEnabled();
      } catch (error) {
        censusMasterExportLogger.warn(
          'Firestore unavailable for monthly export. Falling back to local storage',
          error
        );
        local = true;
      }
    }
    check();
    if (local) allMonthRecords = await getRecordsForMonth(year, month + 1, limitDateStr);
    check();
    const monthRecords = allMonthRecords.filter(
      r => r.date <= limitDateStr && r.date >= limitDateStr.slice(0, 8) + '01'
    );

    if (monthRecords.length === 0) {
      censusMasterExportLogger.warn(`No census records found for ${MONTH_NAMES[month]} ${year}`);
      return {
        outcome: 'no_data',
        userSafeMessage: `No hay datos registrados para las fechas seleccionadas en ${MONTH_NAMES[month]} ${year}.`,
      };
    }

    censusMasterExportLogger.info(`Found ${monthRecords.length} census days to export`);

    const binary = await buildCensusMasterBinary(monthRecords);
    check();
    const missing = missingCensusDates(monthRecords, limitDateStr);
    const label = missing.length ? 'parcial' : local ? 'local' : '';
    const base = getCensusMasterFilename(limitDateStr);
    const filename = label ? base.replace(/\.xlsx$/i, ' - ' + label + '.xlsx') : base;
    const warning = missing.length
      ? (local ? 'Copia local. ' : '') +
        'Faltan los días ' +
        missing.map(date => date.slice(-2)).join(', ') +
        '.'
      : local
        ? 'Copia de este equipo, sin confirmar con el servidor.'
        : undefined;
    const validation = validateExcelExport(binary, filename);

    if (!validation.valid) {
      censusMasterExportLogger.error(`Excel validation failed for ${filename}`, validation.error);
      return {
        outcome: 'failed',
        userSafeMessage:
          'No se pudo generar el archivo Excel. Por favor, recarga la página e intenta de nuevo.',
        reason: validation.error ?? 'unknown_validation_error',
      };
    }

    const blob = new Blob([binary], { type: XLSX_MIME_TYPE });
    recordE2EDownloadArtifact({
      filename,
      blobSize: blob.size,
      blobType: blob.type,
    });
    downloadBlob(blob, filename);
    censusMasterExportLogger.info(
      `📥 Archivo descargado: ${filename} (${binary.byteLength} bytes)`
    );
    return { outcome: 'success', filename, byteLength: binary.byteLength, warning };
  } catch (error) {
    censusMasterExportLogger.error('Failed to generate census master Excel', error);
    const reason = error instanceof Error ? error.message : 'Error desconocido';
    return {
      outcome: 'failed',
      userSafeMessage:
        'No se pudo generar el archivo Excel. Por favor, recarga la página e intenta de nuevo.',
      reason,
    };
  }
};
