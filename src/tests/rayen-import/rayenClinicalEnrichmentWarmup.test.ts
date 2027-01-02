import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import {
  RAYEN_CLINICAL_ENRICHMENT_TIMEOUT_MS,
  warmRayenClinicalEnrichmentBatch,
} from '@/features/rayen-import/bridge/rayenClinicalEnrichmentBatchClient';

const mocks = vi.hoisted(() => ({
  regionalInstance: { region: 'southamerica-west1' },
  getRegionalFunctions: vi.fn(),
  httpsCallable: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('firebase/functions', () => ({ httpsCallable: mocks.httpsCallable }));

describe('clinical batch warm-up', () => {
  beforeEach(() => {
    setSessionGeneration('session-a');
    vi.resetAllMocks();
    mocks.getRegionalFunctions.mockResolvedValue(mocks.regionalInstance);
    vi.spyOn(defaultFunctionsRuntime, 'getRegionalFunctions').mockImplementation(
      mocks.getRegionalFunctions
    );
    mocks.httpsCallable.mockReturnValue(mocks.invoke);
  });

  afterEach(() => {
    setSessionGeneration(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('skips only recent successful warm-ups in the same session', async () => {
    vi.useFakeTimers();
    mocks.invoke.mockResolvedValue({ data: { warmed: true } });
    await warmRayenClinicalEnrichmentBatch();
    await warmRayenClinicalEnrichmentBatch();
    expect(mocks.invoke).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(60_000);
    await warmRayenClinicalEnrichmentBatch();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
    setSessionGeneration('session-b');
    await warmRayenClinicalEnrichmentBatch();
    expect(mocks.invoke).toHaveBeenCalledTimes(3);
  });

  it('calls the clinical save callable with only the warm-up marker', async () => {
    mocks.invoke.mockResolvedValue({ data: { warmed: true } });

    await warmRayenClinicalEnrichmentBatch();

    expect(mocks.getRegionalFunctions).toHaveBeenCalledExactlyOnceWith('southamerica-west1');
    expect(mocks.httpsCallable).toHaveBeenCalledExactlyOnceWith(
      mocks.regionalInstance,
      'applyRayenClinicalEnrichmentBatchSantiago',
      { timeout: RAYEN_CLINICAL_ENRICHMENT_TIMEOUT_MS }
    );
    // Exactly the marker the server recognizes: no patient data, date or contract stamp.
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith({ warmup: true });
  });

  it('settles quietly when the server refuses the warm-up', async () => {
    mocks.invoke.mockRejectedValue(
      Object.assign(new Error('unauthenticated'), { code: 'unauthenticated' })
    );

    await expect(warmRayenClinicalEnrichmentBatch()).resolves.toBeUndefined();
    mocks.invoke.mockResolvedValue({ data: { warmed: true } });
    await warmRayenClinicalEnrichmentBatch();
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });

  it('sends nothing when the Functions runtime is unavailable', async () => {
    mocks.getRegionalFunctions.mockRejectedValue(
      new Error('Firebase app instance is not available yet.')
    );

    await expect(warmRayenClinicalEnrichmentBatch()).resolves.toBeUndefined();
    expect(mocks.httpsCallable).not.toHaveBeenCalled();
  });
});
