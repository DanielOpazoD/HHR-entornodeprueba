// @vitest-environment jsdom
import React from 'react';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RayenImportPolicy } from '@/features/rayen-import/settings/rayenImportSettings';
import type { RayenImportPolicyStatus } from '@/features/rayen-import/hooks/useRayenImportMode';
import type { RayenExtensionHealthState } from '@/features/rayen-import/hooks/useRayenExtensionHealth';
import type { RayenImportEngineValue } from '@/features/rayen-import/hooks/useRayenImportEngine';
import {
  useRayenImport,
  type UseRayenImportReturn,
} from '@/features/rayen-import/hooks/useRayenImport';

const mocks = vi.hoisted(() => ({
  policyState: {
    policy: { mode: 'preview', clinicalBatchMode: 'enforced', revision: 1 } as RayenImportPolicy,
    mode: 'preview' as const,
    clinicalBatchMode: 'enforced' as const,
    status: 'ready' as RayenImportPolicyStatus,
    error: null as string | null,
  },
  engineHostMountCount: 0,
  receivedHostProps: [] as Array<{
    selectedDate?: string;
    policy: RayenImportPolicy;
    policyStatus: RayenImportPolicyStatus;
  }>,
  engineTriggerImport: vi.fn(),
}));

vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ role: 'admin' }),
}));

vi.mock('@/features/rayen-import/hooks/useRayenImportMode', async () => {
  const actual = await vi.importActual<
    typeof import('@/features/rayen-import/hooks/useRayenImportMode')
  >('@/features/rayen-import/hooks/useRayenImportMode');
  return {
    ...actual,
    useRayenImportMode: () => mocks.policyState,
  };
});

vi.mock('@/features/rayen-import/hooks/RayenImportEngineHost', () => ({
  RayenImportEngineHost: ({
    selectedDate,
    policy,
    policyStatus,
    onEngineReady,
  }: {
    selectedDate?: string;
    policy: RayenImportPolicy;
    policyStatus: RayenImportPolicyStatus;
    onEngineReady: (value: RayenImportEngineValue) => void;
  }) => {
    React.useEffect(() => {
      mocks.engineHostMountCount += 1;
      mocks.receivedHostProps.push({ selectedDate, policy, policyStatus });
      onEngineReady({
        mode: policy.mode,
        policyStatus,
        policyBlockReason: null,
        execution: { stage: null, context: null, pending: null },
        diff: null,
        isPreviewOpen: false,
        result: null,
        error: null,
        errorTechnicalDetail: null,
        isAdmin: true,
        staffingProposal: null,
        isStaffingProposalBusy: false,
        staffingProposalError: null,
        refreshStaffingProposal: vi.fn(async () => null),
        triggerImport: mocks.engineTriggerImport,
        previewSnapshot: vi.fn(async () => undefined),
        confirm: vi.fn(async () => undefined),
        cancel: vi.fn(),
        confirmStaffingProposal: vi.fn(async () => false),
        dismissStaffingProposal: vi.fn(),
      } as unknown as RayenImportEngineValue);
    }, [onEngineReady, policy, policyStatus, selectedDate]);
    return null;
  },
}));

const makeHealth = (canSync: boolean): RayenExtensionHealthState =>
  ({
    connection: canSync ? 'ready' : 'partial',
    canSync,
    message: canSync ? 'Lista' : 'Gestión de Camas no está conectada.',
    report: null,
    refresh: vi.fn(),
  }) as unknown as RayenExtensionHealthState;

describe('useRayenImport lazy engine activation', () => {
  beforeEach(() => {
    mocks.engineHostMountCount = 0;
    mocks.receivedHostProps = [];
    mocks.engineTriggerImport.mockReset();
    mocks.engineTriggerImport.mockResolvedValue('started');
  });

  it('drops a click from a previous session while loading the engine', async () => {
    let latest!: UseRayenImportReturn;
    const Harness = () => {
      latest = useRayenImport('2026-04-19');
      return <>{latest.engineHost}</>;
    };
    render(<Harness />);
    let started!: Promise<string>;
    act(() => {
      started = latest.triggerImport(makeHealth(true));
      setSessionGeneration('other');
      setSessionGeneration(null);
    });
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await expect(started).resolves.toBe('blocked');
    expect(mocks.engineTriggerImport).not.toHaveBeenCalled();
  });

  it('does not mount the lazy engine on a disconnected preflight and forwards ready policy on connected trigger', async () => {
    let latest: UseRayenImportReturn | null = null;
    const Harness: React.FC = () => {
      const value = useRayenImport('2026-04-19');
      latest = value;
      return <>{value.engineHost}</>;
    };

    render(<Harness />);
    latest!.preloadEngine!();
    await vi.dynamicImportSettled();
    expect(mocks.engineHostMountCount).toBe(0);

    let disconnectedOutcome: string | undefined;
    await act(async () => {
      disconnectedOutcome = await latest!.triggerImport(makeHealth(false));
    });
    expect(disconnectedOutcome).toBe('blocked');
    expect(mocks.engineHostMountCount).toBe(0);
    expect(mocks.engineTriggerImport).not.toHaveBeenCalled();

    let connectedPromise: Promise<string>;
    act(() => {
      connectedPromise = latest!.triggerImport(makeHealth(true));
    });
    await waitFor(() => {
      expect(mocks.engineHostMountCount).toBe(1);
    });
    const connectedOutcome = await connectedPromise!;
    expect(connectedOutcome).toBe('started');
    expect(mocks.receivedHostProps[0]).toEqual({
      selectedDate: '2026-04-19',
      policy: mocks.policyState.policy,
      policyStatus: 'ready',
    });
    expect(mocks.engineTriggerImport).toHaveBeenCalledTimes(1);
  });
});
