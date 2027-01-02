// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCensusEmailRecipientDeferredSyncEffect } from '@/features/census/email/hooks/useCensusEmailRecipientLists';
import { withRecipientListUseCases } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import { CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST } from '@/features/census/email/services/emailRecipientListService';
import type { GlobalEmailRecipientList } from '@/features/census/email/services/emailRecipientListService';

vi.mock(
  '@/features/census/email/controllers/censusEmailRecipientRuntimeController',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('@/features/census/email/controllers/censusEmailRecipientRuntimeController')
    >()),
    withRecipientListUseCases: vi.fn(),
  })
);

describe('useCensusEmailRecipientDeferredSyncEffect', () => {
  const globalList: GlobalEmailRecipientList = {
    ...CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST,
    recipients: ['anterior@test.com'],
    scope: 'global',
    updatedAt: '2026-04-19T00:00:00.000Z',
    updatedByUid: 'admin-1',
    updatedByEmail: 'admin@test.com',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs deferred sync and maps the resolved runtime state when input is actionable', async () => {
    const onSyncStart = vi.fn();
    const onSyncState = vi.fn();
    const onSyncComplete = vi.fn();
    const executeSyncCensusRecipientList = vi.fn().mockResolvedValue({
      status: 'success',
      data: { skipped: false },
    });
    vi.mocked(withRecipientListUseCases).mockImplementation(run =>
      run({ executeSyncCensusRecipientList } as never)
    );

    renderHook(() =>
      useCensusEmailRecipientDeferredSyncEffect({
        enabled: true,
        canManageGlobalRecipientLists: true,
        recipientsReady: true,
        recipients: ['destino@test.com'],
        lastRemoteRecipients: ['anterior@test.com'],
        recipientLists: [globalList],
        activeRecipientListId: 'census-default',
        user: { uid: 'admin-1', email: 'admin@test.com' },
        onSyncStart,
        onSyncState,
        onSyncComplete,
      })
    );

    await vi.advanceTimersByTimeAsync(250);

    expect(onSyncStart).toHaveBeenCalledTimes(1);
    expect(executeSyncCensusRecipientList).toHaveBeenCalledWith(
      expect.objectContaining({
        canManageGlobalRecipientLists: true,
        recipientsReady: true,
        recipients: ['destino@test.com'],
        lastRemoteRecipients: ['anterior@test.com'],
        activeRecipientListId: 'census-default',
        actor: { uid: 'admin-1', email: 'admin@test.com' },
      })
    );
    expect(onSyncState).toHaveBeenCalledWith({
      recipientsSource: 'firebase',
      recipientsSyncError: null,
      lastRemoteRecipients: ['destino@test.com'],
    });
    expect(onSyncComplete).toHaveBeenCalledTimes(1);
  });

  it('does not schedule sync when the runtime input should be skipped', async () => {
    renderHook(() =>
      useCensusEmailRecipientDeferredSyncEffect({
        enabled: true,
        canManageGlobalRecipientLists: true,
        recipientsReady: true,
        recipients: ['destino@test.com'],
        lastRemoteRecipients: ['destino@test.com'],
        recipientLists: [{ ...globalList, recipients: ['destino@test.com'] }],
        activeRecipientListId: 'census-default',
        user: { uid: 'admin-1', email: 'admin@test.com' },
        onSyncStart: vi.fn(),
        onSyncState: vi.fn(),
        onSyncComplete: vi.fn(),
      })
    );

    await vi.advanceTimersByTimeAsync(250);

    expect(withRecipientListUseCases).not.toHaveBeenCalled();
  });

  it('cancels pending sync before it starts when dependencies stop requiring it', async () => {
    const onSyncComplete = vi.fn();

    const { rerender } = renderHook(
      ({
        recipients,
        lastRemoteRecipients,
      }: {
        recipients: string[];
        lastRemoteRecipients: string[] | null;
      }) =>
        useCensusEmailRecipientDeferredSyncEffect({
          enabled: true,
          canManageGlobalRecipientLists: true,
          recipientsReady: true,
          recipients,
          lastRemoteRecipients,
          recipientLists: [{ ...globalList, recipients }],
          activeRecipientListId: 'census-default',
          user: { uid: 'admin-1', email: 'admin@test.com' },
          onSyncStart: vi.fn(),
          onSyncState: vi.fn(),
          onSyncComplete,
        }),
      {
        initialProps: {
          recipients: ['destino@test.com'],
          lastRemoteRecipients: ['anterior@test.com'],
        },
      }
    );

    rerender({
      recipients: ['destino@test.com'],
      lastRemoteRecipients: ['destino@test.com'],
    });
    await vi.advanceTimersByTimeAsync(250);

    expect(withRecipientListUseCases).not.toHaveBeenCalled();
    expect(onSyncComplete).toHaveBeenCalledTimes(1);
  });

  it.each(['unmount', 'switch list', 'read only'])(
    'ignores stale responses on %s',
    async change => {
      let resolveSync:
        ((value: { status: string; data: { skipped: boolean } }) => void) | undefined;
      vi.mocked(withRecipientListUseCases).mockImplementation(
        () =>
          new Promise(resolve => {
            resolveSync = resolve as typeof resolveSync;
          })
      );
      const onSyncState = vi.fn();
      const onSyncComplete = vi.fn();

      const { unmount, rerender } = renderHook(
        (id: string) =>
          useCensusEmailRecipientDeferredSyncEffect({
            enabled: true,
            canManageGlobalRecipientLists: change !== 'read only',
            recipientsReady: true,
            recipients: id === globalList.id ? ['destino@test.com'] : globalList.recipients,
            lastRemoteRecipients: ['anterior@test.com'],
            recipientLists: [globalList, { ...globalList, id: 'night' }],
            activeRecipientListId: id,
            user: { uid: 'admin-1', email: 'admin@test.com' },
            onSyncStart: vi.fn(),
            onSyncState,
            onSyncComplete,
          }),
        { initialProps: globalList.id }
      );

      await vi.advanceTimersByTimeAsync(250);
      if (change === 'read only') {
        expect(withRecipientListUseCases).not.toHaveBeenCalled();
        return;
      }
      expect(withRecipientListUseCases).toHaveBeenCalledTimes(1);
      if (change === 'unmount') unmount();
      else rerender('night');
      resolveSync?.({ status: 'success', data: { skipped: false } });
      await Promise.resolve();

      expect(onSyncState).not.toHaveBeenCalled();
      expect(onSyncComplete).toHaveBeenCalledTimes(1);
    }
  );
});
