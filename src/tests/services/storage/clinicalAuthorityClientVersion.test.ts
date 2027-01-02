/**
 * Clinical authority callables carry the client runtime contract version as its own top-level
 * field (D7 of DESIGN_DAILY_RECORD_PHASE1_CLINICAL_DERIVED.md): outside `syncContract`, digests and
 * receipts, so an idempotent retry still matches. The Rayen batch client is covered in
 * rayenClinicalEnrichmentBatchClient.test.ts. Synthetic data only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invoke, httpsCallable } = vi.hoisted(() => ({ invoke: vi.fn(), httpsCallable: vi.fn() }));
vi.mock('firebase/functions', () => ({ httpsCallable }));

import { CLIENT_RUNTIME_CONTRACT_VERSION } from '@/constants/runtimeContracts';
import {
  patchDailyRecordWithClinicalAuthorityCallable as patch,
  saveDailyRecordWithClinicalAuthorityCallable as save,
} from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { DataFactory } from '@/tests/factories/DataFactory';

const date = '2026-11-02';
const syncContract = { mutationId: 'synthetic-mutation', changedPaths: ['beds.R1.cudyr'] };
const record = DataFactory.createMockDailyRecord(date, {
  lastUpdated: `${date}T10:00:00.000Z`,
  beds: {},
});

beforeEach(() => {
  vi.clearAllMocks();
  httpsCallable.mockReturnValue(invoke);
  invoke.mockResolvedValue({ data: { success: true, date } });
});

describe('clinical authority callables · client runtime contract version', () => {
  it.each([
    [
      'saveDailyRecordWithClinicalAuthoritySantiago',
      () => save({ date, record, mode: 'enforced', syncContract }),
      { date, record, mode: 'enforced', syncContract },
    ],
    [
      'patchDailyRecordWithClinicalAuthoritySantiago',
      () =>
        patch({
          date,
          patch: { 'beds.R1.cudyr': { changeClothes: 2 } },
          mode: 'enforced',
          origin: 'legacy_guarded_clinical_patch',
          syncContract,
        }),
      {
        date,
        patch: { 'beds.R1.cudyr': { changeClothes: 2 } },
        mode: 'enforced',
        origin: 'legacy_guarded_clinical_patch',
        syncContract,
      },
    ],
  ])('%s sends it top-level, outside syncContract', async (name, call, payload) => {
    await call();

    expect(httpsCallable).toHaveBeenCalledWith({}, name, expect.any(Object));
    expect(invoke).toHaveBeenCalledExactlyOnceWith({
      ...payload,
      clientRuntimeContractVersion: CLIENT_RUNTIME_CONTRACT_VERSION,
    });
    const sent = invoke.mock.calls[0][0] as { syncContract: Record<string, unknown> };
    expect(sent.syncContract).toEqual(syncContract);
    expect(syncContract).not.toHaveProperty('clientRuntimeContractVersion');
  });

  it('does not mutate the caller’s payload', async () => {
    const payload = { date, record, mode: 'enforced' as const, syncContract };
    await save(payload);
    expect(payload).not.toHaveProperty('clientRuntimeContractVersion');
  });
});
