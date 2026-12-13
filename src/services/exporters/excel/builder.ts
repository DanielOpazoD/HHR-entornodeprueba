import type { Workbook } from 'exceljs';
import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';
import { createWorkbook } from '../excelUtils';
import type { CensusMasterWorkbookOptions } from '@/shared/contracts/censusWorkbookContracts';
import {
  buildCensusWorkbookSheetDescriptors,
  reserveUniqueCensusSheetName,
} from './censusWorkbookSheetDescriptorController';
import { createCensusWorkbookDaySheet } from './censusWorkbookDaySheetBuilder';
import { addCensusHiddenSheets } from './censusHiddenSheetsBuilder';

export const applyCensusWorkbookMetadata = (workbook: Workbook): void => {
  workbook.creator = 'Hospital Hanga Roa';
  workbook.created = new Date();
};

export const buildCensusMasterWorkbook = async (
  records: CensusExportRecord[],
  options?: CensusMasterWorkbookOptions
): Promise<Workbook> => {
  if (!records || records.length === 0) {
    throw new Error('No hay registros disponibles para generar el Excel maestro.');
  }

  const usedSheetNames = new Set<string>();
  const workbook = await createWorkbook();
  applyCensusWorkbookMetadata(workbook);

  const descriptors = buildCensusWorkbookSheetDescriptors(records, options);
  const resolvedSheets = descriptors.map(({ record, descriptor }) => ({
    record,
    descriptor,
    resolvedSheetName: reserveUniqueCensusSheetName(descriptor.sheetName, usedSheetNames),
  }));

  await addCensusHiddenSheets(workbook, resolvedSheets);

  resolvedSheets.forEach(({ record, descriptor, resolvedSheetName }) => {
    createCensusWorkbookDaySheet(workbook, record, resolvedSheetName, descriptor.snapshotLabel);
  });

  const visibleSheetIndexes = workbook.worksheets
    .map((sheet, index) => (sheet.state !== 'hidden' ? index : -1))
    .filter(index => index >= 0);
  const lastVisibleSheetIndex = visibleSheetIndexes.at(-1) ?? -1;
  if (lastVisibleSheetIndex >= 0) {
    // Excel opens the workbook on the active tab. Hidden support sheets are inserted first,
    // so we explicitly point the workbook view at the last visible day sheet, which is the
    // most recent census snapshot the user just generated.
    workbook.views = [
      {
        x: 0,
        y: 0,
        width: 10000,
        height: 20000,
        firstSheet: lastVisibleSheetIndex,
        activeTab: lastVisibleSheetIndex,
        visibility: 'visible',
      },
    ];
  }

  return workbook;
};
