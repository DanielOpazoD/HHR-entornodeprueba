import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import {
  MAX_LOCAL_ERROR_LOGS,
  pruneExcessErrorLogs,
  saveErrorLog,
} from '@/services/storage/indexeddb/indexedDbErrorLogService';
import {
  MAX_LOCAL_AUDIT_LOGS,
  pruneExcessAuditLogs,
  saveAuditLog,
} from '@/services/storage/indexeddb/indexedDbAuditLogService';
import type { ErrorLog } from '@/services/logging/errorLogTypes';
import type { AuditLogEntry } from '@/types/auditLogTypes';

const buildErrorLog = (index: number): ErrorLog => ({
  id: `err-${index}`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  message: `Error ${index}`,
  severity: 'medium',
});

const buildAuditLog = (index: number): AuditLogEntry => ({
  id: `audit-${index}`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  userId: 'enfermera@hospitalhangaroa.cl',
  action: 'PATIENT_ADMITTED',
  entityType: 'patient',
  entityId: 'R1',
  details: {},
});

describe('IndexedDB bounded log retention', () => {
  beforeEach(async () => {
    await hospitalDB.errorLogs.clear();
    await hospitalDB.auditLogs.clear();
  });

  it('counts a removed log only once when two tabs prune together', async () => {
    await hospitalDB.auditLogs.bulkPut(Array.from({ length: 2100 }, (_, i) => buildAuditLog(i)));
    const counts = await Promise.all([pruneExcessAuditLogs(), pruneExcessAuditLogs()]);
    expect(counts[0] + counts[1]).toBe(100);
    expect(await hospitalDB.auditLogs.count()).toBe(MAX_LOCAL_AUDIT_LOGS);
    expect(await hospitalDB.auditLogs.get('audit-100')).toBeDefined();
  });

  it('prunes oldest error logs beyond MAX_LOCAL_ERROR_LOGS while keeping newest entries', async () => {
    const seed = Array.from({ length: MAX_LOCAL_ERROR_LOGS }, (_, i) => buildErrorLog(i));
    await hospitalDB.errorLogs.bulkAdd(seed);

    await saveErrorLog(buildErrorLog(MAX_LOCAL_ERROR_LOGS));

    expect(await hospitalDB.errorLogs.count()).toBe(MAX_LOCAL_ERROR_LOGS);
    expect(await hospitalDB.errorLogs.get('err-0')).toBeUndefined();
    expect(await hospitalDB.errorLogs.get(`err-${MAX_LOCAL_ERROR_LOGS}`)).toBeDefined();
  });

  it('prunes excess error logs with a custom cap without touching logs within the cap', async () => {
    await hospitalDB.errorLogs.bulkAdd([buildErrorLog(1), buildErrorLog(2), buildErrorLog(3)]);
    expect(await pruneExcessErrorLogs(5)).toBe(0);
    expect(await pruneExcessErrorLogs(2)).toBe(1);
    expect(await hospitalDB.errorLogs.get('err-1')).toBeUndefined();
    expect(await hospitalDB.errorLogs.get('err-2')).toBeDefined();
    expect(await hospitalDB.errorLogs.get('err-3')).toBeDefined();
  });

  it('prunes oldest audit logs beyond a custom cap and leaves MAX_LOCAL_AUDIT_LOGS bounded', async () => {
    expect(MAX_LOCAL_AUDIT_LOGS).toBe(2000);
    await hospitalDB.auditLogs.bulkPut([
      buildAuditLog(1),
      buildAuditLog(2),
      buildAuditLog(3),
      buildAuditLog(4),
    ]);

    expect(await pruneExcessAuditLogs(2)).toBe(2);
    expect(await hospitalDB.auditLogs.count()).toBe(2);
    expect(await hospitalDB.auditLogs.get('audit-1')).toBeUndefined();
    expect(await hospitalDB.auditLogs.get('audit-2')).toBeUndefined();
    expect(await hospitalDB.auditLogs.get('audit-3')).toBeDefined();
    expect(await hospitalDB.auditLogs.get('audit-4')).toBeDefined();

    await saveAuditLog(buildAuditLog(5));
    expect(await hospitalDB.auditLogs.count()).toBe(3);
  });
});
