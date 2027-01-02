// @vitest-environment jsdom
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  admitLocalRecords,
  deleteRecord,
  getAllDates,
  getAllRecords,
  getPreviousDayRecord,
  getRecordForDateStrict,
  getRecordsForMonth,
  saveRecord,
  saveRecordStrict,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  MAX_LOCAL_AUDIT_LOGS,
  getAuditLogs,
  getAuditLogsForDate,
  pruneExcessAuditLogs,
  saveAuditLog,
} from '@/services/storage/indexeddb/indexedDbAuditLogService';
import { getCatalog, saveCatalog } from '@/services/storage/indexeddb/indexedDbCatalogService';
import { getSetting, saveSettings } from '@/services/storage/indexeddb/indexedDbSettingsService';
import {
  clearAllRecordsForTests,
  clearAuditLogsForTests,
} from '@/tests/support/indexedDbTestReset';
import * as indexedDbCore from '@/services/storage/indexeddb/indexedDbCore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { AuditLogEntry } from '@/types/auditLogTypes';

const FIXED_ISO_TIMESTAMP = '2026-01-15T10:30:00.000Z';

describe('indexedDBService', () => {
  const mockRecord: DailyRecord = {
    date: '2025-01-01',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: FIXED_ISO_TIMESTAMP,
    nurses: [],
    activeExtraBeds: [],
  };

  beforeEach(async () => {
    // Clear all stores before each test
    await clearAllRecordsForTests();
    await indexedDbCore.hospitalDB.syncQueue.clear();
    await clearAuditLogsForTests();
    localStorage.clear();
    localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-diagnostics');
    setSessionGeneration('user:synthetic-diagnostics', 'user:synthetic-diagnostics');
    sessionStorage.clear();
    window.__HHR_E2E_OVERRIDE__ = undefined;
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses durable admission even with a synthetic census override without touching ARCHIVE_CUDYR tasks', async () => {
    window.__HHR_E2E_OVERRIDE__ = { [mockRecord.date]: mockRecord };
    try {
      const [admitted] = await admitLocalRecords([
        { record: mockRecord, remoteRecord: mockRecord, serverConfirmed: true },
      ]);
      expect(admitted.record).toEqual(mockRecord);
      expect(await indexedDbCore.hospitalDB.dailyRecords.get(mockRecord.date)).toEqual(mockRecord);
      const archiveTask = {
        opId: 'ARCHIVE_CUDYR:cudyr:cap-1:1',
        type: 'ARCHIVE_CUDYR' as const,
        key: 'cudyr:cap-1',
        ownerKey: 'user:synthetic-diagnostics',
        payload: { id: 'cap-1' },
        status: 'PENDING' as const,
        timestamp: 1,
        retryCount: 0,
      };
      const id = await indexedDbCore.hospitalDB.syncQueue.add(archiveTask);
      const remoteRecord = { ...mockRecord, nursesDayShift: ['REMOTE'] };
      const [updated] = await admitLocalRecords([
        {
          record: remoteRecord,
          remoteRecord,
          serverConfirmed: true,
        },
      ]);
      expect(updated.status).toBe('admitted');
      expect(updated.record).toEqual(remoteRecord);
      expect(await indexedDbCore.hospitalDB.dailyRecords.get(mockRecord.date)).toEqual(
        remoteRecord
      );
      expect(await indexedDbCore.hospitalDB.syncQueue.toArray()).toEqual([{ ...archiveTask, id }]);
    } finally {
      window.__HHR_E2E_OVERRIDE__ = undefined;
    }
  });

  describe('Daily Records', () => {
    it('admits a remote update during hydration without touching ARCHIVE_CUDYR rows in syncQueue', async () => {
      await saveRecordStrict(mockRecord);
      const archiveId = await indexedDbCore.hospitalDB.syncQueue.add({
        opId: 'ARCHIVE_CUDYR:cudyr:hydration:1',
        type: 'ARCHIVE_CUDYR',
        key: 'cudyr:hydration',
        ownerKey: 'user:synthetic-diagnostics',
        payload: { id: 'hydration' },
        status: 'PENDING',
        timestamp: 1767225600000,
        retryCount: 0,
      });
      const remote = { ...mockRecord, lastUpdated: '2026-01-15T10:31:00.000Z' };
      expect(await saveRecordStrict(remote, { preserveUnresolvedWrites: true })).toMatchObject({
        ok: true,
        store: 'indexeddb',
      });
      expect(await indexedDbCore.hospitalDB.dailyRecords.get(mockRecord.date)).toEqual(remote);
      expect(await indexedDbCore.hospitalDB.syncQueue.get(archiveId)).toMatchObject({
        id: archiveId,
        type: 'ARCHIVE_CUDYR',
        status: 'PENDING',
      });
    });

    it('hydrates the fallback cache without querying unavailable IndexedDB', async () => {
      vi.spyOn(indexedDbCore, 'isDatabaseInFallbackMode').mockReturnValue(true);
      const queueRead = vi
        .spyOn(indexedDbCore.hospitalDB.syncQueue, 'where')
        .mockImplementation(() => {
          throw new Error('IndexedDB unavailable');
        });
      const result = await saveRecordStrict(mockRecord, {
        preserveUnresolvedWrites: true,
      });
      expect(result).toMatchObject({ ok: true, store: 'fallback' });
      expect(queueRead).not.toHaveBeenCalled();
      expect(await getRecordForDateStrict(mockRecord.date)).toMatchObject(mockRecord);
    });

    it('should report the backing store used by strict record saves', async () => {
      const result = await saveRecordStrict(mockRecord);

      expect(result).toMatchObject({
        ok: true,
        operation: 'save',
        store: 'indexeddb',
        dates: ['2025-01-01'],
      });
      await expect(getRecordForDateStrict('2025-01-01')).resolves.toMatchObject({
        date: '2025-01-01',
      });
    });

    it('does not mirror regular localhost writes into legacy localStorage', async () => {
      const result = await saveRecordStrict(mockRecord);

      expect(result.ok).toBe(true);
      expect(localStorage.getItem('hanga_roa_hospital_data')).toBeNull();
      await expect(getRecordForDateStrict('2025-01-01')).resolves.toMatchObject({
        date: '2025-01-01',
      });
    });

    it('should report strict record save failures without dispatching a success result', async () => {
      const putSpy = vi
        .spyOn(indexedDbCore.hospitalDB.dailyRecords, 'put')
        .mockRejectedValueOnce(new Error('quota exceeded'));

      const result = await saveRecordStrict(mockRecord);

      expect(result).toMatchObject({
        ok: false,
        operation: 'save',
        store: 'none',
        dates: ['2025-01-01'],
      });
      expect(result.error).toBeInstanceOf(Error);
      putSpy.mockRestore();
    });

    it('should save and retrieve a record', async () => {
      await saveRecord(mockRecord);
      const retrieved = await getRecordForDateStrict('2025-01-01');
      expect(retrieved).toMatchObject({ date: '2025-01-01' });
    });

    it('should return null for non-existent record', async () => {
      const retrieved = await getRecordForDateStrict('9999-12-31');
      expect(retrieved).toBeNull();
    });

    it('should get all records', async () => {
      await saveRecord(mockRecord);
      await saveRecord({ ...mockRecord, date: '2025-01-02' });

      const all = await getAllRecords();
      expect(Object.keys(all)).toHaveLength(2);
      expect(all['2025-01-01']).toBeDefined();
      expect(all['2025-01-02']).toBeDefined();
    });

    it('should get records for a specific month', async () => {
      await saveRecord({ ...mockRecord, date: '2025-01-01' });
      await saveRecord({ ...mockRecord, date: '2025-01-05' });
      await saveRecord({ ...mockRecord, date: '2025-02-01' });

      const janRecords = await getRecordsForMonth(2025, 1);
      expect(janRecords).toHaveLength(2);
      expect(janRecords.map(record => record.date)).toEqual(['2025-01-05', '2025-01-01']);
    });

    it('should get the previous day record', async () => {
      await saveRecord({ ...mockRecord, date: '2025-01-01' });
      await saveRecord({ ...mockRecord, date: '2025-01-05' });

      const prev = await getPreviousDayRecord('2025-01-10');
      expect(prev?.date).toBe('2025-01-05');
    });

    it('should delete a record', async () => {
      await saveRecord(mockRecord);
      await deleteRecord('2025-01-01');
      const retrieved = await getRecordForDateStrict('2025-01-01');
      expect(retrieved).toBeNull();
    });
  });

  describe('Catalogs', () => {
    it('should save and retrieve catalogs', async () => {
      await saveCatalog('nurses', ['Alice', 'Bob']);
      const list = await getCatalog('nurses');
      expect(list).toEqual(['Alice', 'Bob']);
    });
  });

  describe('Audit Logs Extended', () => {
    it('should get audit logs for a specific date', async () => {
      const log = {
        id: 'a1',
        timestamp: FIXED_ISO_TIMESTAMP,
        action: 'USER_LOGIN',
        userId: 'test@local',
        entityType: 'system',
        entityId: 'auth',
        details: {},
        recordDate: '2025-01-01',
      } as AuditLogEntry;
      await saveAuditLog(log);
      await saveAuditLog({ ...log, id: 'a2', recordDate: '2025-01-02' });

      const logs = await getAuditLogsForDate('2025-01-01');
      expect(logs).toHaveLength(1);
      expect(logs[0].id).toBe('a1');
    });

    it('should respect limit in getAuditLogs', async () => {
      for (let i = 0; i < 5; i++) {
        await saveAuditLog({
          id: `l${i}`,
          timestamp: FIXED_ISO_TIMESTAMP,
          action: 'SYSTEM_ERROR',
          userId: 'test@local',
          entityType: 'system',
          entityId: `log-${i}`,
          details: {},
        } as AuditLogEntry);
      }
      const logs = await getAuditLogs(3);
      expect(logs).toHaveLength(3);
    });

    it('should return all audit logs when no limit is provided', async () => {
      for (let i = 0; i < 5; i++) {
        await saveAuditLog({
          id: `full-${i}`,
          timestamp: FIXED_ISO_TIMESTAMP,
          action: 'SYSTEM_ERROR',
          userId: 'test@local',
          entityType: 'system',
          entityId: `full-log-${i}`,
          details: {},
        } as AuditLogEntry);
      }

      const logs = await getAuditLogs();

      expect(logs).toHaveLength(5);
    });

    it('counts a removed audit log only once when two tabs prune together', async () => {
      const buildAudit = (index: number): AuditLogEntry => ({
        id: `audit-${index}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        userId: 'enfermera@hospitalhangaroa.cl',
        action: 'PATIENT_ADMITTED',
        entityType: 'patient',
        entityId: 'R1',
        details: {},
      });
      await indexedDbCore.hospitalDB.auditLogs.bulkPut(
        Array.from({ length: 2100 }, (_, i) => buildAudit(i))
      );

      const counts = await Promise.all([pruneExcessAuditLogs(), pruneExcessAuditLogs()]);
      expect(counts[0] + counts[1]).toBe(100);
      expect(await indexedDbCore.hospitalDB.auditLogs.count()).toBe(MAX_LOCAL_AUDIT_LOGS);
      expect(await indexedDbCore.hospitalDB.auditLogs.get('audit-100')).toBeDefined();
    });

    it('prunes oldest audit logs beyond a custom cap and leaves MAX_LOCAL_AUDIT_LOGS bounded', async () => {
      expect(MAX_LOCAL_AUDIT_LOGS).toBe(2000);
      const buildAudit = (index: number): AuditLogEntry => ({
        id: `audit-cap-${index}`,
        timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        userId: 'enfermera@hospitalhangaroa.cl',
        action: 'PATIENT_ADMITTED',
        entityType: 'patient',
        entityId: 'R1',
        details: {},
      });
      await indexedDbCore.hospitalDB.auditLogs.bulkPut([
        buildAudit(1),
        buildAudit(2),
        buildAudit(3),
        buildAudit(4),
      ]);

      expect(await pruneExcessAuditLogs(2)).toBe(2);
      expect(await indexedDbCore.hospitalDB.auditLogs.count()).toBe(2);
      expect(await indexedDbCore.hospitalDB.auditLogs.get('audit-cap-1')).toBeUndefined();
      expect(await indexedDbCore.hospitalDB.auditLogs.get('audit-cap-2')).toBeUndefined();
      expect(await indexedDbCore.hospitalDB.auditLogs.get('audit-cap-3')).toBeDefined();
      expect(await indexedDbCore.hospitalDB.auditLogs.get('audit-cap-4')).toBeDefined();

      await saveAuditLog(buildAudit(5));
      expect(await indexedDbCore.hospitalDB.auditLogs.count()).toBe(3);
    });
  });

  describe('Settings', () => {
    it('should save and get settings', async () => {
      await saveSettings({ theme: 'dark' });
      const val = await getSetting('theme', 'light');
      expect(val).toBe('dark');
    });

    it('rolls back the recipient selection when the second setting cannot be cloned', async () => {
      expect(await saveSettings({ addresses: ['a@example.test'], active: 'a' })).toBe('indexeddb');
      expect(
        await saveSettings({ addresses: ['b@example.test'], active: () => 'b' })
      ).toBeUndefined();
      expect(await getSetting('addresses', [])).toEqual(['a@example.test']);
      expect(await getSetting('active', null)).toBe('a');
    });

    it('should return default value if setting not found', async () => {
      const val = await getSetting('non-existent', 'default');
      expect(val).toBe('default');
    });
  });

  describe('Utilities and Edge Cases', () => {
    it('should return all dates sorted correctly', async () => {
      await saveRecord({ ...mockRecord, date: '2025-01-01' });
      await saveRecord({ ...mockRecord, date: '2025-01-03' });
      await saveRecord({ ...mockRecord, date: '2025-01-02' });

      const dates = await getAllDates();
      expect(dates).toEqual(['2025-01-03', '2025-01-02', '2025-01-01']);
    });

    it('should check if indexedDB is available', () => {
      expect(indexedDbCore.isIndexedDBAvailable()).toBe(true);
    });

    it('should report fallback mode correctly', () => {
      // In tests we are using real fake-indexeddb usually, so it should be false
      expect(indexedDbCore.isDatabaseInFallbackMode()).toBe(false);
    });
  });
});
