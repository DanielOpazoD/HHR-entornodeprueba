import * as censusMasterWorkbook from '@/services/exporters/censusMasterWorkbook';
import * as downloadBlobModule from '@/utils/downloadBlob';
import * as excelValidation from '@/utils/excelValidation';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';

import type { CensusExportRecord } from '@/shared/contracts/censusExportRecord';
import { CensusMonthUnavailableError } from '@/services/storage/firestore/firestoreRecordQueries';

const mocks = vi.hoisted(() => ({
  getMonthRecordsFromFirestore: vi.fn(),
  getRecordsForMonth: vi.fn(),
  saveAs: vi.fn(),
}));

vi.mock('@/services/storage/firestore', () => ({
  getMonthRecordsFromFirestore: mocks.getMonthRecordsFromFirestore,
}));
vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  getRecordsForMonth: mocks.getRecordsForMonth,
}));

beforeEach(() => {
  vi.spyOn(censusMasterWorkbook, 'buildCensusMasterBinary').mockResolvedValue(
    new Uint8Array([1, 2, 3])
  );
  vi.spyOn(censusMasterWorkbook, 'getCensusMasterFilename').mockReturnValue(
    'Censo_2026-03-06.xlsx'
  );
  vi.spyOn(excelValidation, 'validateExcelExport').mockReturnValue({ valid: true });
  vi.spyOn(downloadBlobModule, 'downloadBlob').mockImplementation(
    mocks.saveAs as typeof downloadBlobModule.downloadBlob
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

import { generateCensusMasterExcel } from '@/services/exporters/censusMasterExport';

const localDay = { date: '2026-03-05', beds: {} } as unknown as CensusExportRecord;

describe('census master Excel month source', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('falls back to this device when the server cannot be read, instead of reporting no data', async () => {
    mocks.getMonthRecordsFromFirestore.mockRejectedValueOnce(
      new CensusMonthUnavailableError(2026, 2, new Error('offline'))
    );
    mocks.getRecordsForMonth.mockResolvedValueOnce([localDay]);

    const result = await generateCensusMasterExcel(2026, 2, 6);

    expect(mocks.getRecordsForMonth).toHaveBeenCalledWith(2026, 3, '2026-03-06');
    expect(result).toMatchObject({
      outcome: 'success',
      filename: 'Censo_2026-03-06 - parcial.xlsx',
      warning: expect.stringContaining('01, 02, 03, 04, 06'),
    });
    expect(mocks.saveAs).toHaveBeenCalledTimes(1);
  });

  it('reads only the requested range and keeps a complete official filename', async () => {
    mocks.getMonthRecordsFromFirestore.mockResolvedValueOnce(
      [1, 2, 3, 4, 5, 6].map(n => ({ ...localDay, date: '2026-03-0' + n }))
    );
    expect(await generateCensusMasterExcel(2026, 2, 6)).toMatchObject({
      outcome: 'success',
      filename: 'Censo_2026-03-06.xlsx',
    });
    expect(mocks.getMonthRecordsFromFirestore).toHaveBeenCalledWith(2026, 2, '2026-03-06');
  });
  it('does not download after leaving the selected day', async () => {
    let active = true;
    mocks.getMonthRecordsFromFirestore.mockImplementationOnce(async () => {
      active = false;
      return [localDay];
    });
    expect((await generateCensusMasterExcel(2026, 2, 6, () => active)).outcome).toBe('failed');
    expect(mocks.saveAs).not.toHaveBeenCalled();
  });
  it('reports no data only when the month was really read and has no days', async () => {
    mocks.getMonthRecordsFromFirestore.mockResolvedValueOnce([]);

    const result = await generateCensusMasterExcel(2026, 2, 6);

    expect(result.outcome).toBe('no_data');
    expect(mocks.getRecordsForMonth).not.toHaveBeenCalled();
  });
});
