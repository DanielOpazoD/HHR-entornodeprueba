// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePatientTransfers } from '@/features/census/hooks/usePatientTransfers';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { PersistDailyRecord } from '@/application/shared/dailyRecordCoreContracts';

vi.mock('@/context/AuditContext', () => ({
  useAuditContext: () => ({ logEvent: vi.fn(), logPatientTransfer: vi.fn() }),
}));

describe('transfer inline persistence', () => {
  it('reports failed persistence to the inline editor', async () => {
    const record = asStoredDailyRecordShape({
      ...DataFactory.createMockDailyRecord('2026-11-04'),
      transfers: [{ id: 'transfer-1', patientName: 'Sintético', time: '' }],
    });
    const save = vi
      .fn<PersistDailyRecord>()
      .mockRejectedValueOnce(new Error('Synthetic save failure'));
    const { result } = renderHook(() => usePatientTransfers(record, save));
    let saved;
    await act(async () => {
      saved = await result.current.updateTransfer('transfer-1', {
        receivingCenter: 'Centro Sintético',
      });
    });
    expect(saved).toBe(false);
  });

  it('rejects a paperwork save after another editor advanced the draft', async () => {
    const packId = 'hospital-salvador';
    const draft = {
      version: 1 as const,
      updatedAt: '2026-11-04T13:00:00.000Z',
      values: { preparedBy: 'Enfermería de prueba' },
      templateVersions: {},
    };
    const record = DataFactory.createMockDailyRecord('2026-11-04', {
      transfers: [
        DataFactory.createMockTransfer({
          id: 'transfer-1',
          receivingCenter: 'Hospital Salvador',
          paperwork: { [packId]: draft },
        }),
      ],
    });
    const save = vi.fn<PersistDailyRecord>();
    const { result } = renderHook(() => usePatientTransfers(record, save));
    let saved;
    await act(async () => {
      saved = await result.current.updateTransfer(
        'transfer-1',
        { paperwork: { [packId]: draft } },
        { packId, revision: '2026-11-04T12:00:00.000Z' }
      );
    });
    expect(saved).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});
