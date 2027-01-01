// @vitest-environment jsdom
import React from 'react';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { act, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RayenImportPolicy } from '@/features/rayen-import/settings/rayenImportSettings';
import type { RayenImportPolicyStatus } from '@/features/rayen-import/hooks/useRayenImportMode';
import type { RayenExtensionHealthState } from '@/features/rayen-import/hooks/useRayenExtensionHealth';
import type { RayenImportEngineValue } from '@/features/rayen-import/hooks/useRayenImportEngine';
import {
  useRayenImport,
  type UseRayenImportReturn,
} from '@/features/rayen-import/hooks/useRayenImport';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';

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

vi.unmock('@/context/AuthContext');
const render = createAuthRender(createTestAuthValue({ role: 'admin' }));

vi.mock('@/features/rayen-import/hooks/useRayenImportMode', async () => {
  const actual = await vi.importActual<
    typeof import('@/features/rayen-import/hooks/useRayenImportMode')
  >('@/features/rayen-import/hooks/useRayenImportMode');
  return {
    ...actual,
    useRayenImportMode: () => mocks.policyState,
  };
});

const hostModule = {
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
};

const makeHealth = (canSync: boolean): RayenExtensionHealthState =>
  ({
    connection: canSync ? 'ready' : 'partial',
    canSync,
    message: canSync ? 'Lista' : 'Gestión de Camas no está conectada.',
    report: null,
    refresh: vi.fn(),
  }) as unknown as RayenExtensionHealthState;

const renderToolbar = () => {
  let latest!: UseRayenImportReturn;
  const Harness = ({ day }: { day: string }) => {
    latest = useRayenImport(day);
    return <>{latest.engineHost}</>;
  };
  const view = render(<Harness day="2026-04-19" />);
  return {
    state: () => latest,
    changeDay: () => view.rerender(<Harness day="2026-04-20" />),
    start: () => {
      let started!: Promise<string>;
      act(() => {
        started = latest.triggerImport(makeHealth(true));
      });
      return started;
    },
  };
};

describe('useRayenImport lazy engine activation', () => {
  beforeEach(() => {
    vi.doMock('@/features/rayen-import/workflow/RayenImportEngineHost', () => hostModule);
    mocks.engineHostMountCount = 0;
    mocks.receivedHostProps = [];
    mocks.engineTriggerImport.mockReset();
    mocks.engineTriggerImport.mockResolvedValue('started');
  });

  it('drops a click from a previous session while loading the engine', async () => {
    const toolbar = renderToolbar();
    const started = toolbar.start();
    setSessionGeneration('other');
    setSessionGeneration(null);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await expect(started).resolves.toBe('blocked');
    expect(mocks.engineHostMountCount).toBe(0);
    expect(mocks.engineTriggerImport).not.toHaveBeenCalled();
  });

  it('discards a pending click when changing days and allows a new one', async () => {
    const toolbar = renderToolbar();
    const stale = toolbar.start();
    toolbar.changeDay();
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await expect(stale).resolves.toBe('blocked');
    expect(mocks.engineHostMountCount).toBe(0);
    const fresh = toolbar.start();
    await waitFor(() => expect(mocks.engineTriggerImport).toHaveBeenCalledOnce());
    await expect(fresh).resolves.toBe('started');
    expect(mocks.receivedHostProps.map(props => props.selectedDate)).toEqual(['2026-04-20']);
  });

  it('releases all callers on a failed download and allows retry without reloading', async () => {
    vi.doMock('@/features/rayen-import/workflow/RayenImportEngineHost', () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    });
    const toolbar = renderToolbar();
    const pending = [toolbar.start(), toolbar.start()];
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await expect(Promise.all(pending)).resolves.toEqual(['blocked', 'blocked']);
    expect(toolbar.state().engineLoadFailed).toBe(true);
    expect(mocks.engineTriggerImport).not.toHaveBeenCalled();

    vi.doMock('@/features/rayen-import/workflow/RayenImportEngineHost', () => hostModule);
    const next = toolbar.start();
    await waitFor(() => expect(mocks.engineTriggerImport).toHaveBeenCalledOnce());
    await expect(next).resolves.toBe('started');
    expect(toolbar.state().error).toBeNull();
  });

  it('does not mount the lazy engine on a disconnected preflight and forwards ready policy on connected trigger', async () => {
    const toolbar = renderToolbar();
    toolbar.state().preloadEngine!();
    await vi.dynamicImportSettled();
    expect(mocks.engineHostMountCount).toBe(0);

    await act(async () => {
      await expect(toolbar.state().triggerImport(makeHealth(false))).resolves.toBe('blocked');
    });
    expect(mocks.engineHostMountCount).toBe(0);
    expect(mocks.engineTriggerImport).not.toHaveBeenCalled();

    const connectedPromise = toolbar.start();
    await waitFor(() => {
      expect(mocks.engineHostMountCount).toBe(1);
    });
    const connectedOutcome = await connectedPromise;
    expect(connectedOutcome).toBe('started');
    expect(mocks.receivedHostProps[0]).toEqual({
      selectedDate: '2026-04-19',
      policy: mocks.policyState.policy,
      policyStatus: 'ready',
    });
    expect(mocks.engineTriggerImport).toHaveBeenCalledTimes(1);
  });
});
