// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CURRENT_SCHEMA_VERSION, LEGACY_SCHEMA_VERSION } from '@/constants/version';
import {
  BACKEND_RUNTIME_CONTRACT_VERSION,
  CLIENT_RUNTIME_CONTRACT_VERSION,
} from '@/constants/runtimeContracts';
import type { RemoteRuntimeContract } from '@/services/config/runtimeContractClient';

vi.unmock('@/context/VersionContext');
const { fetchContract, mockApplyAvailableAppUpdate } = vi.hoisted(() => ({
  fetchContract: vi.fn(),
  mockApplyAvailableAppUpdate: vi.fn(),
}));
vi.mock('@/services/config/runtimeContractClient', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/config/runtimeContractClient')>()),
  fetchRemoteRuntimeContract: fetchContract,
}));
vi.mock('@/services/config/clientBootstrapRecovery', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/config/clientBootstrapRecovery')>()),
  applyAvailableAppUpdate: mockApplyAvailableAppUpdate,
}));
import { VersionProvider, useVersion } from '@/context/VersionContext';
import {
  clearAvailableBuildUpdate,
  markChunkLoadUpdateSuspected,
  publishAvailableBuildUpdate,
} from '@/shared/runtime/appBuildUpdateSignal';

const compatible: RemoteRuntimeContract = {
  backendRuntimeContractVersion: BACKEND_RUNTIME_CONTRACT_VERSION,
  minSupportedClientRuntimeContractVersion: CLIENT_RUNTIME_CONTRACT_VERSION,
  supportedSchemaVersion: CURRENT_SCHEMA_VERSION,
  legacySchemaFloorVersion: LEGACY_SCHEMA_VERSION,
};
const deferredContract = () => {
  let resolve!: (value: RemoteRuntimeContract | null) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<RemoteRuntimeContract | null>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  clearAvailableBuildUpdate();
  fetchContract.mockReset().mockResolvedValue(compatible);
  mockApplyAvailableAppUpdate.mockReset().mockResolvedValue(true);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('runtime contract provider lifecycle', () => {
  it('shares an in-flight check across mount, focus, visibility and manual triggers', async () => {
    const first = deferredContract();
    fetchContract.mockReturnValueOnce(first.promise);
    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      void view.result.current.checkRuntimeContract();
    });
    expect(fetchContract).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(compatible));
    expect(view.result.current.runtimeContract).toEqual(compatible);
    await act(async () => view.result.current.checkRuntimeContract());
    expect(fetchContract).toHaveBeenCalledTimes(2);
  });

  it('does not clear a newer schema observation when an older compatible response arrives', async () => {
    const first = deferredContract();
    fetchContract.mockReturnValueOnce(first.promise);
    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    act(() => view.result.current.checkVersion(CURRENT_SCHEMA_VERSION + 1));
    await act(async () => first.resolve(compatible));
    expect(view.result.current.isOutdated).toBe(true);
    expect(view.result.current.updateReason).toBe('schema_ahead_of_client');
    expect(view.result.current.remoteVersion).toBe(CURRENT_SCHEMA_VERSION + 1);
    expect(fetchContract).toHaveBeenCalledTimes(1);
  });

  it('publishes the in-flight check before request initiation can re-enter it', async () => {
    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    await act(async () => undefined);
    const pending = deferredContract();
    fetchContract.mockImplementationOnce(() => {
      window.dispatchEvent(new Event('focus'));
      return pending.promise;
    });
    await act(async () => {
      void view.result.current.checkRuntimeContract();
    });
    expect(fetchContract).toHaveBeenCalledTimes(2);
    await act(async () => pending.resolve(compatible));
  });

  it('recovers after a rejected check without suppressing the next explicit check', async () => {
    const first = deferredContract();
    fetchContract.mockReturnValueOnce(first.promise);
    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    await act(async () => first.reject(new Error('synthetic offline')));
    expect(view.result.current.runtimeContract).toBeNull();
    await act(async () => view.result.current.checkRuntimeContract());
    expect(view.result.current.runtimeContract).toEqual(compatible);
    expect(fetchContract).toHaveBeenCalledTimes(2);
  });

  it('shows a runtime incompatibility then clears it after an explicit compatible check', async () => {
    fetchContract.mockResolvedValue({
      ...compatible,
      minSupportedClientRuntimeContractVersion: CLIENT_RUNTIME_CONTRACT_VERSION + 1,
    });
    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    await act(async () => undefined);
    expect(view.result.current.isOutdated).toBe(true);
    expect(view.result.current.updateReason).toBe('runtime_contract_mismatch');
    fetchContract.mockResolvedValue(compatible);
    await act(async () => view.result.current.checkRuntimeContract());
    expect(view.result.current.isOutdated).toBe(false);
    expect(view.result.current.updateReason).toBe('current');
    expect(fetchContract).toHaveBeenCalledTimes(2);
  });

  it('does not start a check from an old callback after unmount', async () => {
    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    await act(async () => undefined);
    const check = view.result.current.checkRuntimeContract;
    view.unmount();
    await act(async () => {
      await check();
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(300_000);
    });
    expect(fetchContract).toHaveBeenCalledTimes(1);
  });

  it('does not broadcast a new context object on parent re-renders when version state is unchanged', async () => {
    let consumerRenders = 0;
    const Consumer = React.memo(function VersionConsumer() {
      consumerRenders += 1;
      useVersion();
      return null;
    });
    const stableChild = <Consumer />;
    const { rerender } = render(<VersionProvider>{stableChild}</VersionProvider>);
    await act(async () => undefined);

    const settledRenders = consumerRenders;
    rerender(<VersionProvider>{stableChild}</VersionProvider>);
    rerender(<VersionProvider>{stableChild}</VersionProvider>);
    // Re-checking an identical contract must also preserve context reference stability.
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(consumerRenders).toBe(settledRenders);
  });

  it('throttles passive focus and visibility rechecks within the 60s cooldown while keeping explicit checks immediate', async () => {
    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    await act(async () => undefined);
    expect(fetchContract).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(fetchContract).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
      window.dispatchEvent(new Event('focus'));
    });
    expect(fetchContract).toHaveBeenCalledTimes(2);

    // Explicit manual check still runs immediately regardless of cooldown.
    await act(async () => view.result.current.checkRuntimeContract());
    expect(fetchContract).toHaveBeenCalledTimes(3);
  });

  it('aborts an in-flight runtime contract probe when the provider unmounts', async () => {
    let passedSignal: AbortSignal | undefined;
    const first = deferredContract();
    fetchContract.mockImplementationOnce((options?: { signal?: AbortSignal }) => {
      passedSignal = options?.signal;
      return first.promise;
    });

    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    await act(async () => undefined);
    expect(passedSignal?.aborted).toBe(false);

    view.unmount();
    expect(passedSignal?.aborted).toBe(true);
  });

  it('exposes non-blocking build updates, supports dismissal per version, and re-surfaces on newer version or chunk failure', async () => {
    const view = renderHook(() => useVersion(), { wrapper: VersionProvider });
    await act(async () => undefined);
    expect(view.result.current.availableBuildUpdate).toBeNull();
    expect(view.result.current.isOutdated).toBe(false);

    act(() => {
      publishAvailableBuildUpdate({
        localVersion: 'deploy-001',
        serverVersion: 'deploy-002',
        buildDate: '2026-12-30T00:00:00.000Z',
        reason: 'new-version',
      });
    });
    expect(view.result.current.availableBuildUpdate).toMatchObject({
      serverVersion: 'deploy-002',
      reason: 'new-version',
    });
    expect(view.result.current.isOutdated).toBe(false);

    act(() => view.result.current.dismissBuildUpdate());
    expect(view.result.current.availableBuildUpdate).toBeNull();

    // A chunk load failure escalates the reason and re-surfaces the alert even if dismissed earlier.
    act(() => markChunkLoadUpdateSuspected());
    expect(view.result.current.availableBuildUpdate).toMatchObject({
      serverVersion: 'deploy-002',
      reason: 'chunk-load-error',
    });

    await act(async () => {
      await view.result.current.applyBuildUpdate();
    });
    expect(mockApplyAvailableAppUpdate).toHaveBeenCalledTimes(1);
    expect(view.result.current.isApplyingBuildUpdate).toBe(true);

    // If a beforeunload prompt lets the user stay on the page, the busy state recovers cleanly.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(view.result.current.isApplyingBuildUpdate).toBe(false);
  });

  it('skips runtime contract network probes when enableRuntimeContractCheck is false while still exposing build updates', async () => {
    const Wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
      <VersionProvider enableRuntimeContractCheck={false}>{children}</VersionProvider>
    );
    const view = renderHook(() => useVersion(), { wrapper: Wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(fetchContract).not.toHaveBeenCalled();

    act(() => {
      publishAvailableBuildUpdate({
        localVersion: 'deploy-001',
        serverVersion: 'deploy-002',
        buildDate: '2026-12-30T00:00:00.000Z',
        reason: 'new-version',
      });
    });
    expect(view.result.current.availableBuildUpdate?.serverVersion).toBe('deploy-002');
  });
});
