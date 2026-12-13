import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';

import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import type {
  CensusMasterWorkbookOptions,
  CensusWorkbookSheetDescriptor,
} from '@/shared/contracts/censusWorkbookContracts';

const EXCEL_SHEET_NAME_MAX_LENGTH = 31;

export const reserveUniqueCensusSheetName = (name: string, used: Set<string>): string => {
  const base = name.replace(/[\\/?*:[\]]/g, '-').trim() || 'Hoja';
  let candidate = base.slice(0, EXCEL_SHEET_NAME_MAX_LENGTH);
  for (let n = 2; used.has(candidate.toLowerCase()); n++) {
    const suffix = ' (' + n + ')';
    candidate = base.slice(0, EXCEL_SHEET_NAME_MAX_LENGTH - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
};

export interface CensusWorkbookResolvedSheetDescriptor {
  record: CensusExportRecord;
  descriptor: CensusWorkbookSheetDescriptor;
}

export const buildCensusWorkbookSheetDescriptors = (
  sourceRecords: CensusExportRecord[],

  options?: CensusMasterWorkbookOptions
): CensusWorkbookResolvedSheetDescriptor[] => {
  const providedDescriptors = options?.sheetDescriptors || [];
  if (providedDescriptors.length === 0) {
    return [...sourceRecords]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((record, index) => ({
        record,
        descriptor: {
          recordDate: record.date,
          sheetName: formatDateDDMMYYYY(record.date),
          sortOrder: index,
        } as CensusWorkbookSheetDescriptor,
      }));
  }

  return [...providedDescriptors]
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map(descriptor => {
      const record =
        typeof descriptor.recordLookupIndex === 'number'
          ? sourceRecords[descriptor.recordLookupIndex]
          : sourceRecords.find(candidate => candidate.date === descriptor.recordDate);

      if (!record) {
        throw new Error(`No se encontró registro para la fecha: ${descriptor.recordDate}`);
      }

      return { record, descriptor };
    });
};
