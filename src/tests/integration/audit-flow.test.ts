import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { User } from 'firebase/auth';
import type { AuditLogEntry } from '@/types/auditLogTypes';

// Unmock audit services to test the REAL logic
vi.unmock('../../services/admin/auditService');

import { setDoc } from 'firebase/firestore';
import { logThrottledViewEvent } from '@/services/admin/auditService';
import { defaultAuditPort } from '@/application/ports/auditPort';
import { auth } from '@/services/firebase-runtime/firebaseConfig';

// Mock Firestore
vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: vi.fn(),
    doc: vi.fn(),
    setDoc: vi.fn().mockResolvedValue(undefined),
    getDocs: vi.fn(),
    query: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    Timestamp: {
      now: vi.fn(() => new Date('2026-02-20T00:00:00.000Z')),
    },
    where: vi.fn(),
  };
});

const mockSaveAuditLog = vi.fn();
const mockGetAuditLogs = vi.fn();

vi.mock('../../services/storage/indexeddb/indexedDbAuditLogService', () => ({
  saveAuditLog: (log: AuditLogEntry) => mockSaveAuditLog(log),
  getAuditLogs: (limit: number) => mockGetAuditLogs(limit),
  getAuditLogsForDate: vi.fn(),
  getAuditLogsInRange: vi.fn().mockResolvedValue([]),
}));

const writtenEntry = (): AuditLogEntry => vi.mocked(setDoc).mock.calls[0][1] as AuditLogEntry;

const mockAuditState = {
  email: 'doctor@hospital.cl',
  uid: 'doctor-123',
};

vi.mock('../../services/admin/utils/auditUtils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/admin/utils/auditUtils')>()),
  getCurrentUserEmail: vi.fn(() => mockAuditState.email),
  getCurrentUserUid: vi.fn(() => mockAuditState.uid),
  getCurrentAuditSession: vi.fn(() => ({
    uid: mockAuditState.uid,
    email: mockAuditState.email,
    displayName: 'Doctor Account',
  })),
}));

// Mock current user
const mockAuth = vi.mocked(auth);
const authState = mockAuth as typeof auth & { currentUser: User | null };

describe('Audit Flow Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAuditLogs.mockResolvedValue([]);

    // Mock default user
    mockAuditState.email = 'doctor@hospital.cl';
    mockAuditState.uid = 'doctor-123';
    authState.currentUser = {
      email: 'doctor@hospital.cl',
      uid: 'doctor-123',
    } as User;
  });

  it('should log patient admission to Firestore only, with the masked and full document', async () => {
    await defaultAuditPort.writeEvent(
      'doctor@hospital.cl',
      'PATIENT_ADMITTED',
      'patient',
      'BED_01',
      {
        patientName: 'Juan Pérez',
        bedId: 'BED_01',
        pathology: 'Test Pathology',
        rut: '12345678-9',
      },
      '12345678-9',
      '2024-12-25'
    );

    expect(mockSaveAuditLog).not.toHaveBeenCalled();
    const call = writtenEntry();
    expect(call.action).toBe('PATIENT_ADMITTED');
    expect(call.userId).toBe('doctor@hospital.cl');
    expect(call.patientIdentifier).toContain('***'); // Masked RUT
    expect(call.details.rut).toBe('12345678-9');
    expect(call.entityId).toBe('BED_01');
  });

  it('should log patient discharge with correct details', async () => {
    await defaultAuditPort.writeEvent(
      'doctor@hospital.cl',
      'PATIENT_DISCHARGED',
      'discharge',
      'BED_02',
      { patientName: 'Maria Jara', status: 'Vivo', bedId: 'BED_02', rut: '98765432-1' },
      '98765432-1',
      '2024-12-25'
    );

    const call = writtenEntry();
    expect(call.action).toBe('PATIENT_DISCHARGED');
    expect(call.details.status).toBe('Vivo');
  });

  it('should log patient view for institutional shared accounts too', async () => {
    mockAuditState.email = 'hospitalizados@hospitalhangaroa.cl';
    authState.currentUser = {
      email: 'hospitalizados@hospitalhangaroa.cl',
    } as User;

    await logThrottledViewEvent(
      'VIEW_PATIENT',
      'BED_01',
      { patientName: 'Juan Pérez', bedId: 'BED_01', rut: '12345678-9' },
      '2024-12-25'
    );

    expect(setDoc).toHaveBeenCalledTimes(1);
  });

  it('should log patient view for regular users', async () => {
    mockAuditState.email = 'other@hospital.cl';
    authState.currentUser = {
      email: 'other@hospital.cl', // Regular user
    } as User;

    // Clear throttle state to ensure fresh test
    sessionStorage.clear();

    // The function should complete without throwing
    const result = logThrottledViewEvent(
      'VIEW_PATIENT',
      'BED_01',
      { patientName: 'Juan Pérez', bedId: 'BED_01', rut: '12345678-9' },
      '2024-12-25'
    );

    expect(result).toBeInstanceOf(Promise);
    await expect(result).resolves.toBeUndefined();
  });
});
