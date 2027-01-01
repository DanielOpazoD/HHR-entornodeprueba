// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, render as renderBare, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hospitalDB, ensureDbReady } from '@/services/storage/indexeddb/indexedDbCore';
import {
  getAuditLogs,
  getAuditLogsForDate,
  getAuditLogsInRange,
} from '@/services/storage/indexeddb/indexedDbAuditLogService';
import { createAuditCoreService } from '@/services/admin/auditService';
import { defaultAuditPort } from '@/application/ports/auditPort';
import { saveAuditLog } from '@/services/storage/indexeddb/indexedDbAuditLogService';
import { executeFetchAuditLogs } from '@/application/audit/fetchAuditLogsUseCase';
import { AuditView } from '@/features/admin/components/AuditView';
import { createTestUIValue, createUIWrapper } from '@/tests/support/uiTestContext';
import type { AuditLogEntry } from '@/types/auditLogTypes';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync off for this file through the real runtime switch, not a module double.
setFirestoreEnabled(false);

vi.unmock('@/services/admin/auditService');
vi.unmock('../services/admin/auditService');

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ role: 'admin' }) }));
vi.mock('@/context/AuditContext', () => ({ useAuditContext: () => ({ logEvent: vi.fn() }) }));
const UIWrapper = createUIWrapper(createTestUIValue({ confirm: vi.fn() }));
const render = (element: ReactElement) => renderBare(element, { wrapper: UIWrapper });
vi.mock('@/features/admin/components/internal/audit/ExportKeysPanel', () => ({
  ExportKeysPanel: () => null,
}));

const date = '2026-07-01';
const range = {
  fromIso: '2026-07-01T00:00:00.000Z',
  toIso: '2026-07-02T00:00:00.000Z',
  limit: 100,
};
const entry: AuditLogEntry = {
  id: 'synthetic-event',
  timestamp: new Date().toISOString(),
  userId: 'synthetic@hospital.test',
  action: 'PATIENT_DIAGNOSIS_CHANGED',
  entityType: 'patient',
  entityId: 'synthetic-episode',
  recordDate: date,
  details: { patientName: 'Paciente Sintético', changes: { diagnosis: { old: 'A', new: 'B' } } },
};
const failRead = () =>
  vi
    .spyOn(Object.getPrototypeOf(hospitalDB.auditLogs.toCollection()), 'toArray')
    .mockRejectedValue(new Error('synthetic IndexedDB read failure'));

beforeEach(async () => {
  await ensureDbReady();
  await hospitalDB.auditLogs.clear();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('audit local read failures', () => {
  it.each([
    ['general', () => getAuditLogs()],
    ['date', () => getAuditLogsForDate(date)],
    ['range', () => getAuditLogsInRange(range)],
  ] as const)('%s rejects a failed read of a populated real Dexie table', async (_name, read) => {
    await hospitalDB.auditLogs.put(entry);
    failRead();
    await expect(read()).rejects.toThrow('synthetic IndexedDB read failure');
  });
  it('keeps truly empty periods empty', async () => {
    expect(await getAuditLogs()).toEqual([]);
    expect(await getAuditLogsForDate(date)).toEqual([]);
    expect(await getAuditLogsInRange(range)).toEqual([]);
  });
  it('reports a failed general query through the existing outcome', async () => {
    failRead();
    expect(await executeFetchAuditLogs()).toMatchObject({ status: 'failed' });
  });
  it('reports failure when remote and real local reads both fail', async () => {
    const service = createAuditCoreService(
      {
        getDocs: vi.fn().mockRejectedValue(new Error('synthetic remote failure')),
        getDoc: vi.fn(),
        setDoc: vi.fn(),
      },
      { saveAuditLog, getAuditLogs, getAuditLogsForDate, getAuditLogsInRange },
      { shouldUseRemoteAuditSync: () => true }
    );
    failRead();
    expect(
      await executeFetchAuditLogs(
        {},
        { auditPort: { ...defaultAuditPort, fetchLogs: service.getAuditLogs } }
      )
    ).toMatchObject({ status: 'failed' });
    await expect(service.getAuditLogsForDate(date)).rejects.toThrow(
      'synthetic IndexedDB read failure'
    );
  });
  it('does not declare no activity or enable export when the initial read fails', async () => {
    failRead();
    render(<AuditView />);
    await screen.findByRole('alert');
    expect(screen.queryByText('Sin actividad para este período y filtros.')).toBeNull();
    expect(screen.getByRole('button', { name: /Exportar/i })).toBeDisabled();
  });
  it('keeps displayed events after refresh failure and disables their export', async () => {
    await hospitalDB.auditLogs.put(entry);
    render(<AuditView />);
    await screen.findByText('Paciente Sintético');
    failRead();
    fireEvent.click(screen.getByRole('button', { name: /Actualizar/i }));
    await screen.findByRole('alert');
    expect(screen.getByText('Paciente Sintético')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Exportar/i })).toBeDisabled();
  });
});
