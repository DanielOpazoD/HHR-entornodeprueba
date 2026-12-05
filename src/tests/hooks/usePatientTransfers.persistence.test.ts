// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePatientTransfers } from '@/features/census/hooks/usePatientTransfers';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type {
  ApplyDailyRecordPatch,
  PersistDailyRecord,
} from '@/application/shared/dailyRecordCoreContracts';

vi.mock('@/context/AuditContext', () => ({
  useAuditContext: () => ({ logEvent: vi.fn(), logPatientTransfer: vi.fn() }),
}));

const packId = 'hospital-salvador';
const draft = {
  version: 1 as const,
  updatedAt: '2026-11-04T13:00:00.000Z',
  values: { preparedBy: 'Enfermería de prueba' },
  templateVersions: {},
};
const updatedDraft = { ...draft, updatedAt: '2026-11-04T14:00:00.000Z' };
const paperworkRecord = () =>
  DataFactory.createMockDailyRecord('2026-11-04', {
    transfers: [
      DataFactory.createMockTransfer({
        id: 'transfer-1',
        receivingCenter: 'Hospital Salvador',
        paperwork: { [packId]: draft },
      }),
    ],
  });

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
    const record = paperworkRecord();
    const save = vi.fn<PersistDailyRecord>();
    const patch = vi.fn<ApplyDailyRecordPatch>();
    const { result } = renderHook(() => usePatientTransfers(record, save, undefined, patch));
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
    expect(patch).not.toHaveBeenCalled();
  });

  it('requires the current server commit for paperwork while leaving ordinary edits unchanged', async () => {
    const record = paperworkRecord();
    const save = vi.fn<PersistDailyRecord>();
    const patch = vi.fn<ApplyDailyRecordPatch>().mockRejectedValueOnce(new Error('Sin conexión'));
    const { result } = renderHook(() => usePatientTransfers(record, save, undefined, patch));
    await act(async () => {
      const saved = await result.current.updateTransfer(
        'transfer-1',
        { paperwork: { [packId]: updatedDraft } },
        { packId, revision: draft.updatedAt }
      );
      expect(saved).toBe(false);
    });
    expect(patch).toHaveBeenNthCalledWith(
      1,
      {
        transfers: [
          expect.objectContaining({ id: 'transfer-1', paperwork: { [packId]: updatedDraft } }),
        ],
      },
      { consistency: 'remote_confirmed', requireAtomicCas: true, baseRecord: record }
    );
    expect(save).not.toHaveBeenCalled();

    await act(async () => {
      const saved = await result.current.updateTransfer('transfer-1', {
        diagnosis: 'Dato ficticio',
      });
      expect(saved).toBe(true);
    });
    expect(patch.mock.calls[1]).toHaveLength(1);
  });

  it('does not fall back to a whole-record save for paperwork', async () => {
    const save = vi.fn<PersistDailyRecord>();
    const { result } = renderHook(() => usePatientTransfers(paperworkRecord(), save));
    await act(async () => {
      const saved = await result.current.updateTransfer(
        'transfer-1',
        { paperwork: { [packId]: updatedDraft } },
        { packId, revision: draft.updatedAt }
      );
      expect(saved).toBe(false);
    });
    expect(save).not.toHaveBeenCalled();
  });

  it('supports the explicit local browser fixture with the same transfers-only patch', async () => {
    vi.stubEnv('VITE_E2E_MODE', 'true');
    window.localStorage.setItem('hhr_e2e_force_local_only_sync', 'true');
    try {
      const save = vi.fn<PersistDailyRecord>();
      const patch = vi.fn<ApplyDailyRecordPatch>();
      const { result } = renderHook(() =>
        usePatientTransfers(paperworkRecord(), save, undefined, patch)
      );
      await act(async () => {
        const saved = await result.current.updateTransfer(
          'transfer-1',
          { paperwork: { [packId]: updatedDraft } },
          { packId, revision: draft.updatedAt }
        );
        expect(saved).toBe(true);
      });
      expect(patch.mock.calls).toHaveLength(1);
      expect(patch.mock.calls[0]).toHaveLength(1);
      expect(Object.keys(patch.mock.calls[0][0])).toEqual(['transfers']);
      expect(save).not.toHaveBeenCalled();
    } finally {
      window.localStorage.removeItem('hhr_e2e_force_local_only_sync');
      vi.unstubAllEnvs();
    }
  });
});
