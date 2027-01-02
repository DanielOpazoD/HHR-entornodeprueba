import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultAuditPort } from '@/application/ports/auditPort';
import * as auditService from '@/services/admin/auditService';
import * as auditUtils from '@/services/admin/utils/auditUtils';
import * as connectionRuntimeMocks from '@/services/admin/auditSession/auditConnectionRuntime';

describe('defaultAuditPort', () => {
  let getCurrentUserUidSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auditService.logAuditEvent).mockResolvedValue(undefined as never);
    getCurrentUserUidSpy = vi.spyOn(auditUtils, 'getCurrentUserUid').mockReturnValue('doctor-123');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ends the connection of the person leaving even if someone else signed in meanwhile', async () => {
    getCurrentUserUidSpy.mockReturnValue('next-person');
    try {
      await defaultAuditPort.logUserLogout('doctor@hospital.cl', 'manual', 'doctor-123');
      expect(connectionRuntimeMocks.endCurrentAuditConnection).toHaveBeenCalledWith(
        'manual',
        'doctor-123'
      );
    } finally {
      getCurrentUserUidSpy.mockReturnValue('doctor-123');
    }
  });

  it('refuses to report success for an audit event the server did not keep', async () => {
    const write = () =>
      defaultAuditPort.writeEvent(
        'doctor@hospital.cl',
        'DAILY_RECORD_DELETED',
        'dailyRecord',
        'd',
        {
          date: 'd',
        }
      );
    vi.mocked(auditService.logAuditEvent).mockResolvedValueOnce('rejected');
    await expect(write()).rejects.toThrow('No se pudo guardar el evento de auditoría.');
    vi.mocked(auditService.logAuditEvent).mockResolvedValueOnce('failed');
    await expect(write()).rejects.toThrow('No se pudo guardar el evento de auditoría.');
    vi.mocked(auditService.logAuditEvent).mockResolvedValueOnce('stored');
    await expect(write()).resolves.toBeUndefined();
  });

  it('closes the device connection on logout and reads periods by range', async () => {
    vi.mocked(auditService.getAuditLogsInRange).mockResolvedValue([]);

    await defaultAuditPort.logUserLogout('doctor@hospital.cl', 'automatic');
    await defaultAuditPort.fetchLogsInRange({
      fromIso: '2026-10-22T05:00:00.000Z',
      toIso: '2026-10-23T05:00:00.000Z',
      limit: 3000,
    });

    expect(connectionRuntimeMocks.endCurrentAuditConnection).toHaveBeenCalledWith(
      'automatic',
      'doctor-123'
    );
    expect(auditService.getAuditLogsInRange).toHaveBeenCalledWith({
      fromIso: '2026-10-22T05:00:00.000Z',
      toIso: '2026-10-23T05:00:00.000Z',
      limit: 3000,
    });
  });
});
