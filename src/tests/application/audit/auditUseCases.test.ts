import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeFetchAuditLogs } from '@/application/audit/fetchAuditLogsUseCase';
import { loadExecuteWriteAuditEventFrom } from '@/application/audit/writeAuditEventUseCaseLoader';
import * as auditService from '@/services/admin/auditService';
import { createApplicationSuccess } from '@/shared/contracts/applicationOutcomeFactories';
import type { AuditLogEntry } from '@/types/auditLogTypes';

describe('executeFetchAuditLogs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns fetched logs on success', async () => {
    const logs: AuditLogEntry[] = [
      {
        id: '1',
        timestamp: '2026-03-14T10:00:00.000Z',
        userId: 'doctor@test.com',
        action: 'USER_LOGIN',
        entityType: 'user',
        entityId: 'doctor@test.com',
        details: {},
      },
    ];
    vi.mocked(auditService.getAuditLogs).mockResolvedValueOnce(logs);

    const result = await executeFetchAuditLogs({ limit: 25 });

    expect(result.status).toBe('success');
    expect(result.data).toEqual(logs);
    expect(auditService.getAuditLogs).toHaveBeenCalledWith(25);
  });

  it('fetches the full historical audit log when no limit is requested', async () => {
    vi.mocked(auditService.getAuditLogs).mockResolvedValueOnce([]);

    const result = await executeFetchAuditLogs();

    expect(result.status).toBe('success');
    expect(auditService.getAuditLogs).toHaveBeenCalledWith(undefined);
  });

  it('returns failed outcome on error', async () => {
    vi.mocked(auditService.getAuditLogs).mockRejectedValueOnce(new Error('fetch failed'));

    const result = await executeFetchAuditLogs();

    expect(result.status).toBe('failed');
    expect(result.issues[0]?.message).toBe('fetch failed');
    expect(result.data).toEqual([]);
  });
});

describe('loadExecuteWriteAuditEventFrom', () => {
  it('returns the loaded audit writer when the lazy module import succeeds', async () => {
    const writer = async () => createApplicationSuccess(null);

    const loadedWriter = await loadExecuteWriteAuditEventFrom(async () => ({
      executeWriteAuditEvent: writer,
    }));

    expect(loadedWriter).toBe(writer);
  });

  it('returns a failing audit writer instead of rejecting when the lazy module import fails', async () => {
    const loadedWriter = await loadExecuteWriteAuditEventFrom(async () => {
      throw new Error('audit chunk unavailable');
    });

    const outcome = await loadedWriter({
      userId: 'nurse@hospital.cl',
      action: 'PATIENT_TRANSFERRED',
      entityType: 'transfer',
      entityId: 'R1',
      details: { bedId: 'R1' },
    });

    expect(outcome.status).toBe('failed');
    expect(outcome.issues[0]?.kind).toBe('unknown');
    expect(outcome.issues[0]?.message).toContain('audit chunk unavailable');
  });
});
