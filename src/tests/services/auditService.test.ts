import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import * as firestore from 'firebase/firestore';
import type { AuditLogEntry } from '@/types/auditLogTypes';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';

// Force unmock because it's globally mocked in setup.ts
vi.unmock('../../services/admin/auditService');

// Mock Firestore
vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  class MockTimestamp {
    constructor(
      public seconds: number,
      public nanoseconds: number
    ) {}
    static now() {
      return new MockTimestamp(1735689600, 0);
    }
    toDate() {
      return {
        toISOString: () => '2025-01-01T00:00:00.000Z',
      } as unknown as Date;
    }
  }
  return {
    ...actual,
    collection: vi.fn(),
    doc: vi.fn(),
    setDoc: vi.fn().mockResolvedValue(undefined),
    getDocs: vi.fn(),
    query: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    where: vi.fn(),
    Timestamp: MockTimestamp,
  };
});

// Now import the service
import {
  logThrottledViewEvent,
  getAuditLogs,
  getAuditLogsForDate,
} from '@/services/admin/auditService';
import { defaultAuditPort } from '@/application/ports/auditPort';
import * as auditUtils from '@/services/admin/utils/auditUtils';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';

describe('AuditService', () => {
  const mockPatientRut = '12345678-9';
  const mockDate = '2025-01-01';

  let getCurrentUserEmailSpy: ReturnType<typeof vi.spyOn>;
  let auditLogsPutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.clear();
    }
    await hospitalDB.auditLogs.clear();
    auditLogsPutSpy = vi.spyOn(hospitalDB.auditLogs, 'put');
    getCurrentUserEmailSpy = vi
      .spyOn(auditUtils, 'getCurrentUserEmail')
      .mockReturnValue('tester@hospital.cl');
    vi.spyOn(auditUtils, 'getCurrentUserUid').mockReturnValue('uid-123');
    vi.spyOn(auditUtils, 'getCurrentAuditSession').mockImplementation(() => ({
      uid: 'uid-123',
      email: auditUtils.getCurrentUserEmail(),
      displayName: 'Tester Account',
    }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await hospitalDB.auditLogs.clear();
  });

  describe('Logging Helpers', () => {
    it('should log patient admission with masked RUT', async () => {
      await defaultAuditPort.writeEvent(
        'tester@hospital.cl',
        'PATIENT_ADMITTED',
        'patient',
        'R1',
        { patientName: 'Patient A', bedId: 'R1', pathology: 'Diag', rut: mockPatientRut },
        mockPatientRut,
        mockDate
      );
      const entry = vi.mocked(firestore.setDoc).mock.calls[0][1] as AuditLogEntry;
      expect(entry.patientIdentifier).toBe('12345***-*');
      expect(entry.details.rut).toBe(mockPatientRut);
      // With Firestore available the device keeps no second copy of patient data.
      expect(auditLogsPutSpy).not.toHaveBeenCalled();
    });

    it('should log patient discharge', async () => {
      await defaultAuditPort.writeEvent(
        'tester@hospital.cl',
        'PATIENT_DISCHARGED',
        'discharge',
        'R1',
        { patientName: 'Patient A', status: 'ALTA_DOMICILIO', bedId: 'R1', rut: mockPatientRut },
        mockPatientRut,
        mockDate
      );
      expect((vi.mocked(firestore.setDoc).mock.calls[0][1] as AuditLogEntry).action).toBe(
        'PATIENT_DISCHARGED'
      );
    });

    it('should log patient transfer', async () => {
      await defaultAuditPort.writeEvent(
        'tester@hospital.cl',
        'PATIENT_TRANSFERRED',
        'transfer',
        'R1',
        {
          patientName: 'Patient A',
          destination: 'OTRO_HOSPITAL',
          bedId: 'R1',
          rut: mockPatientRut,
        },
        mockPatientRut,
        mockDate
      );
      expect((vi.mocked(firestore.setDoc).mock.calls[0][1] as AuditLogEntry).action).toBe(
        'PATIENT_TRANSFERRED'
      );
    });
  });

  describe('Throttling & Filtering', () => {
    it('should throttle frequent VIEW events', async () => {
      // First call should log
      await logThrottledViewEvent('VIEW_PATIENT', 'R1', { name: 'X' }, mockDate);
      expect(firestore.setDoc).toHaveBeenCalledTimes(1);

      // Second call immediately after should NOT log
      await logThrottledViewEvent('VIEW_PATIENT', 'R1', { name: 'X' }, mockDate);
      expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    });

    it('should log view events for institutional shared accounts too', async () => {
      getCurrentUserEmailSpy.mockReturnValue('hospitalizados@hospitalhangaroa.cl');
      await logThrottledViewEvent('VIEW_PATIENT', 'R1', { name: 'X' }, mockDate);
      expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    });
  });

  describe('Retrieval', () => {
    it('should fetch recent logs from Firestore and preserve Timestamp payloads', async () => {
      const Timestamp = (await import('firebase/firestore')).Timestamp;
      vi.mocked(firestore.getDocs).mockResolvedValue({
        docs: [
          {
            id: 'log1',
            data: () => ({
              action: 'LOGIN',
              timestamp: Timestamp.now(),
            }),
          },
        ],
      } as unknown as Awaited<ReturnType<typeof firestore.getDocs>>);

      const logs = await getAuditLogs();
      expect(logs.length).toBe(1);
      expect(logs[0].action).toBe('LOGIN');
    });

    it('should fetch logs for specific date and fallback to IDB on error', async () => {
      const consoleSpies = suppressConsole(['error']);
      vi.mocked(firestore.getDocs).mockRejectedValue(new Error('Firestore down'));
      await hospitalDB.auditLogs.put({
        id: 'idb-1',
        timestamp: '2025-01-01T10:00:00.000Z',
        userId: 'tester@hospital.cl',
        action: 'USER_LOGIN',
        entityType: 'user',
        entityId: 'uid-123',
        details: {},
        recordDate: mockDate,
      });

      try {
        const logs = await getAuditLogsForDate(mockDate);
        expect(logs[0].id).toBe('idb-1');
      } finally {
        restoreConsole(consoleSpies);
      }
    });
  });
});
