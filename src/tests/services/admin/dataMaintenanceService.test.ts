import * as auditUtilsModule from '@/services/admin/utils/auditUtils';
import * as downloadBlobModule from '@/utils/downloadBlob';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';

const {
  mockGetRecordsRange,
  mockGetRecordForDate,
  mockAdmitRemoteDailyRecords,
  mockGetRemoteRecordsRange,
  mockSaveAs,
  mockRepositorySave,
} = vi.hoisted(() => ({
  mockGetRecordsRange: vi.fn(),
  mockGetRecordForDate: vi.fn(),
  mockAdmitRemoteDailyRecords: vi.fn(),
  mockGetRemoteRecordsRange: vi.fn(),
  mockSaveAs: vi.fn(),
  mockRepositorySave: vi.fn(),
}));

import { logAuditEvent } from '@/services/admin/auditService';
import {
  exportMonthRecordsWithOutcome,
  exportYearToDateRecordsWithOutcome,
  importRecordsFromBackup,
} from '@/features/admin/services/dataMaintenanceService';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync on for this file through the real runtime switch, not a module double.
setFirestoreEnabled(true);

vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  getRecordsRange: mockGetRecordsRange,
  getRecordForDateStrict: mockGetRecordForDate,
}));

vi.mock('@/services/repositories/dailyRecordLocalCachePersistence', () => ({
  admitRemoteDailyRecords: mockAdmitRemoteDailyRecords,
}));
vi.mock('@/services/storage/firestore', () => ({
  getRecordsRangeFromFirestore: mockGetRemoteRecordsRange,
}));

let auditEmailSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  auditEmailSpy = vi
    .spyOn(auditUtilsModule, 'getCurrentUserEmail')
    .mockImplementation((() => 'admin@hanga.roa') as typeof auditUtilsModule.getCurrentUserEmail);
});
afterEach(() => {
  auditEmailSpy?.mockRestore();
});

vi.mock('@/services/repositories/dailyRecordRepositoryWriteService', () => ({
  saveDetailed: mockRepositorySave,
}));
let downloadBlobSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  downloadBlobSpy = vi
    .spyOn(downloadBlobModule, 'downloadBlob')
    .mockImplementation(mockSaveAs as typeof downloadBlobModule.downloadBlob);
});
afterEach(() => {
  downloadBlobSpy?.mockRestore();
});

describe('dataMaintenanceService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T15:00:00.000Z') });
    mockAdmitRemoteDailyRecords.mockImplementation(async candidates =>
      candidates.map(({ record }: { record: DailyRecord }) => ({ record, status: 'admitted' }))
    );
    mockRepositorySave.mockResolvedValue(undefined);
    mockGetRecordForDate.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('exports year-to-date records using a bounded date range', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-03T10:00:00-06:00'));

    mockGetRecordsRange.mockResolvedValue([
      {
        date: '2026-01-01',
        beds: {},
        activeExtraBeds: [],
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '2026-01-01T08:00:00.000Z',
      },
    ]);
    mockGetRemoteRecordsRange.mockResolvedValue([
      {
        date: '2026-01-01',
        beds: {},
        activeExtraBeds: [],
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '2026-01-01T10:00:00.000Z',
      },
      {
        date: '2026-03-03',
        beds: {},
        activeExtraBeds: [],
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '2026-03-03T10:00:00.000Z',
      },
    ]);

    await expect(exportYearToDateRecordsWithOutcome(2026)).resolves.toMatchObject({
      status: 'success',
    });

    expect(mockGetRecordsRange).toHaveBeenCalledWith('2026-01-01', '2026-03-03');
    expect(mockGetRemoteRecordsRange).toHaveBeenCalledWith('2026-01-01', '2026-03-03');
    expect(mockAdmitRemoteDailyRecords).toHaveBeenCalledTimes(1);
    expect(mockSaveAs).toHaveBeenCalledTimes(1);
    expect(mockSaveAs.mock.calls[0]?.[1]).toContain('Respaldo HHR 2026 hasta Marzo_03.json');
    expect(vi.mocked(logAuditEvent)).toHaveBeenCalledWith(
      'admin@hanga.roa',
      'DATA_EXPORTED',
      'dailyRecord',
      '2026-YTD',
      expect.objectContaining({
        year: 2026,
        throughDate: '2026-03-03',
        recordCount: 2,
        exportScope: 'year-to-date',
      })
    );
  });

  it('fails when there are no records to export for the selected annual range', async () => {
    mockGetRecordsRange.mockResolvedValue([]);
    mockGetRemoteRecordsRange.mockResolvedValue([]);

    await expect(exportYearToDateRecordsWithOutcome(2026)).resolves.toMatchObject({
      status: 'failed',
      reason: 'no_records',
      userSafeMessage: 'No hay registros para exportar en el rango anual seleccionado.',
      issues: [expect.objectContaining({ kind: 'not_found' })],
    });
  });

  it('exports monthly records after hydrating the selected range from Firestore', async () => {
    mockGetRecordsRange.mockResolvedValue([
      {
        date: '2026-03-01',
        beds: {},
        activeExtraBeds: [],
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '2026-03-01T08:00:00.000Z',
      },
    ]);
    mockGetRemoteRecordsRange.mockResolvedValue([
      {
        date: '2026-03-01',
        beds: {},
        activeExtraBeds: [],
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '2026-03-01T10:00:00.000Z',
      },
      {
        date: '2026-03-02',
        beds: {},
        activeExtraBeds: [],
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '2026-03-02T10:00:00.000Z',
      },
    ]);

    await expect(exportMonthRecordsWithOutcome(2026, 3)).resolves.toMatchObject({
      status: 'success',
    });

    expect(mockGetRecordsRange).toHaveBeenCalledWith('2026-03-01', '2026-03-31');
    expect(mockGetRemoteRecordsRange).toHaveBeenCalledWith('2026-03-01', '2026-03-31');
    expect(mockAdmitRemoteDailyRecords).toHaveBeenCalledTimes(1);
    expect(mockSaveAs.mock.calls.at(-1)?.[1]).toContain('Respaldo HHR Marzo 2026.json');
  });

  it('returns a success result for monthly exports through the new explicit contract', async () => {
    mockGetRecordsRange.mockResolvedValue([
      {
        date: '2026-03-01',
        beds: {},
        activeExtraBeds: [],
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '2026-03-01T08:00:00.000Z',
      },
    ]);
    mockGetRemoteRecordsRange.mockResolvedValue([]);

    await expect(exportMonthRecordsWithOutcome(2026, 3)).resolves.toMatchObject({
      status: 'success',
      data: expect.objectContaining({
        status: 'success',
        reason: 'unknown',
      }),
    });
  });

  it('repairs legacy records during backup import and reports repaired count', async () => {
    const result = await importRecordsFromBackup({
      version: '1.0',
      exportDate: '2026-03-03T10:00:00.000Z',
      year: 2026,
      month: 3,
      recordCount: 1,
      records: [
        asStoredDailyRecordShape({
          date: '2026-03-03',
          beds: {
            R1: {
              patientName: 'Paciente Legacy',
              status: 'ESTADO_INVALIDO',
              clinicalEvents: [null],
            },
          },
          discharges: [],
          transfers: [],
          cma: [],
          activeExtraBeds: [],
          lastUpdated: '2026-03-03T10:00:00.000Z',
        }),
      ],
    });

    expect(result).toEqual({ success: 1, failed: 0, repaired: 1, outcome: 'repaired' });
    expect(mockRepositorySave).toHaveBeenCalledWith(
      expect.objectContaining({
        date: '2026-03-03',
        beds: expect.objectContaining({
          R1: expect.objectContaining({ patientName: 'Paciente Legacy' }),
        }),
      }),
      undefined,
      { authoringSession: captureAuthoringSession(), writeOrigin: 'backup_restore' }
    );
    expect(vi.mocked(logAuditEvent)).toHaveBeenCalledWith(
      'admin@hanga.roa',
      'DATA_IMPORTED',
      'dailyRecord',
      '2026-3',
      expect.objectContaining({ repairedCount: 1, outcome: 'repaired' })
    );
  });

  it('counts a backup day whose only repair is a discarded top-level field', async () => {
    const result = await importRecordsFromBackup({
      version: '1.0',
      exportDate: '2026-03-03T10:00:00.000Z',
      year: 2026,
      month: 3,
      recordCount: 1,
      records: [asStoredDailyRecordShape({ date: '2026-03-03', beds: {}, medicalSignature: 42 })],
    });

    expect(result).toEqual({ success: 1, failed: 0, repaired: 1, outcome: 'repaired' });
    expect(mockRepositorySave.mock.calls[0][0]).not.toHaveProperty('medicalSignature');
  });

  it('never replaces a newer local split day with an unmarked backup copy (D10)', async () => {
    const backupDay = (date: string) =>
      ({
        date,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
        activeExtraBeds: [],
        lastUpdated: `${date}T09:00:00.000Z`,
      }) satisfies DailyRecord;
    mockGetRecordForDate.mockImplementation(async (date: string) =>
      date === '2026-03-03'
        ? {
            ...backupDay(date),
            lastUpdated: `${date}T12:00:00.000Z`,
            clinicalDerivedLayout: { version: 1, generation: 'gen_synthetic_a' },
          }
        : { ...backupDay(date), lastUpdated: `${date}T12:00:00.000Z` }
    );

    const result = await importRecordsFromBackup({
      version: '1.0',
      exportDate: '2026-03-05T10:00:00.000Z',
      year: 2026,
      month: 3,
      recordCount: 2,
      records: [backupDay('2026-03-03'), backupDay('2026-03-04')],
    });

    // The split day is left alone; the unmarked local day is restored as before.
    expect(result).toEqual({ success: 1, failed: 1, repaired: 0, outcome: 'partial' });
    expect(mockRepositorySave).toHaveBeenCalledTimes(1);
    expect(mockRepositorySave).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-03-04' }),
      undefined,
      { authoringSession: captureAuthoringSession(), writeOrigin: 'backup_restore' }
    );

    // A local day that cannot be read might be split: it fails closed, never as "no local day".
    mockRepositorySave.mockClear();
    mockGetRecordForDate.mockRejectedValue(new Error('synthetic IndexedDB failure'));
    const unreadable = await importRecordsFromBackup({
      version: '1.0',
      exportDate: '2026-03-05T10:00:00.000Z',
      year: 2026,
      month: 3,
      recordCount: 1,
      records: [backupDay('2026-03-04')],
    });
    expect(unreadable).toEqual({ success: 0, failed: 1, repaired: 0, outcome: 'blocked' });
    expect(mockRepositorySave).not.toHaveBeenCalled();
  });

  it('rejects frozen historical dates (< cutoff) during JSON backup import', async () => {
    vi.setSystemTime(new Date('2027-01-02T17:00:00.000Z'));
    const backupDay = (date: string) =>
      ({
        date,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
        activeExtraBeds: [],
        lastUpdated: `${date}T09:00:00.000Z`,
      }) satisfies DailyRecord;

    const mixed = await importRecordsFromBackup({
      version: '1.0',
      exportDate: '2026-11-16T10:00:00.000Z',
      year: 2026,
      month: 11,
      recordCount: 2,
      records: [backupDay('2026-11-14'), backupDay('2026-11-15')],
    });
    expect(mixed).toEqual({ success: 1, failed: 1, repaired: 0, outcome: 'partial' });
    expect(mockRepositorySave).toHaveBeenCalledTimes(1);
    expect(mockRepositorySave).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-11-15' }),
      undefined,
      { authoringSession: captureAuthoringSession(), writeOrigin: 'backup_restore' }
    );

    mockRepositorySave.mockClear();
    const frozenOnly = await importRecordsFromBackup({
      version: '1.0',
      exportDate: '2026-11-14T10:00:00.000Z',
      year: 2026,
      month: 11,
      recordCount: 1,
      records: [backupDay('2026-11-14')],
    });
    expect(frozenOnly).toEqual({ success: 0, failed: 1, repaired: 0, outcome: 'blocked' });
    expect(mockRepositorySave).not.toHaveBeenCalled();
  });
});
