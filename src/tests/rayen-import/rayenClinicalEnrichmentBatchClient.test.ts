import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_RUNTIME_CONTRACT_VERSION } from '@/constants/runtimeContracts';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import {
  callRayenClinicalEnrichmentBatch,
  warmRayenClinicalEnrichmentBatch,
  type RayenClinicalEnrichmentBatchPayload,
} from '@/features/rayen-import/bridge/rayenClinicalEnrichmentBatchClient';

const mocks = vi.hoisted(() => ({
  regionalInstance: { region: 'southamerica-west1' },
  getRegionalFunctions: vi.fn(),
  getFunctions: vi.fn(),
  httpsCallable: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('firebase/functions', () => ({ httpsCallable: mocks.httpsCallable }));

const payload: RayenClinicalEnrichmentBatchPayload = {
  date: '2026-09-30',
  authorityDate: '2026-09-30',
  runId: 'synthetic-run',
  mutationId: 'synthetic-mutation',
  expectedLastUpdated: '2026-09-30T12:00:00.000Z',
  baseRevision: 2,
  fieldContractVersion: 2,
  mode: 'enforced',
  patches: [],
};

describe('clinical batch regional client', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getRegionalFunctions.mockResolvedValue(mocks.regionalInstance);
    vi.spyOn(defaultFunctionsRuntime, 'getRegionalFunctions').mockImplementation(
      mocks.getRegionalFunctions
    );
    vi.spyOn(defaultFunctionsRuntime, 'getFunctions').mockImplementation(mocks.getFunctions);
    mocks.httpsCallable.mockReturnValue(mocks.invoke);
  });

  afterEach(() => {
    setSessionGeneration(null);
    vi.restoreAllMocks();
  });

  it('a recent save replaces only warm-up, never another mutation', async () => {
    mocks.invoke.mockResolvedValue({ data: { success: true, authorityStatus: 'ok' } });
    await callRayenClinicalEnrichmentBatch(payload);
    await warmRayenClinicalEnrichmentBatch();
    await callRayenClinicalEnrichmentBatch({ ...payload, mutationId: 'next' });
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    expect(mocks.invoke).toHaveBeenLastCalledWith(expect.objectContaining({ mutationId: 'next' }));
  });

  it('does not send when runtime initialization crosses the session boundary', async () => {
    setSessionGeneration('session-a');
    mocks.getRegionalFunctions.mockImplementation(async () => {
      setSessionGeneration('session-b');
      return mocks.regionalInstance;
    });
    await expect(callRayenClinicalEnrichmentBatch(payload)).rejects.toThrow('La sesión cambió.');
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('does not return a late batch response to the replacement session', async () => {
    setSessionGeneration('session-a');
    mocks.invoke.mockImplementation(async () => {
      setSessionGeneration('session-b');
      return { data: { success: true } };
    });
    await expect(callRayenClinicalEnrichmentBatch(payload)).rejects.toThrow('La sesión cambió.');
    expect(mocks.invoke).toHaveBeenCalledOnce();
  });

  it('uses the deployed regional runtime, adds the client contract version and keeps the timeout', async () => {
    const response = {
      success: true,
      date: payload.date,
      mode: payload.mode,
      authorityStatus: 'idempotent',
      targetCount: 0,
      fieldCount: 0,
    };
    mocks.invoke.mockResolvedValue({ data: response });

    await expect(callRayenClinicalEnrichmentBatch(payload)).resolves.toBe(response);
    expect(mocks.getRegionalFunctions).toHaveBeenCalledExactlyOnceWith('southamerica-west1');
    expect(mocks.httpsCallable).toHaveBeenCalledExactlyOnceWith(
      mocks.regionalInstance,
      'applyRayenClinicalEnrichmentBatchSantiago',
      { timeout: 20_000 }
    );
    // The version travels as its own top-level field; the caller's payload is not mutated.
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith({
      ...payload,
      clientRuntimeContractVersion: CLIENT_RUNTIME_CONTRACT_VERSION,
    });
    expect(payload).not.toHaveProperty('clientRuntimeContractVersion');
    expect(mocks.getFunctions).not.toHaveBeenCalled();
  });

  it.each(['functions/deadline-exceeded', 'functions/permission-denied', 'functions/aborted'])(
    'preserves %s without a second-region fallback or an extra invocation',
    async code => {
      const error = { code, message: 'synthetic rejection' };
      mocks.invoke.mockRejectedValue(error);

      await expect(callRayenClinicalEnrichmentBatch(payload)).rejects.toBe(error);
      expect(mocks.invoke).toHaveBeenCalledTimes(1);
      expect(mocks.httpsCallable).toHaveBeenCalledTimes(1);
      expect(mocks.getRegionalFunctions).toHaveBeenCalledTimes(1);
      expect(mocks.getFunctions).not.toHaveBeenCalled();
    }
  );

  it('does not invoke or fall back when regional initialization fails', async () => {
    const error = new Error('synthetic initialization failure');
    mocks.getRegionalFunctions.mockRejectedValue(error);

    await expect(callRayenClinicalEnrichmentBatch(payload)).rejects.toBe(error);
    expect(mocks.httpsCallable).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.getFunctions).not.toHaveBeenCalled();
  });
});
