// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { defaultCensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import {
  useCensusEmailRecipientLists,
  useCensusEmailRecipientDeferredSyncEffect,
} from '@/features/census/email/hooks/useCensusEmailRecipientLists';

vi.mock('@/features/census/email/use-cases/censusRecipientListUseCases', () => {
  throw new Error('unavailable');
});

it('reports lazy use-case load failures for each list action without mutating recipients', async () => {
  const { result } = renderHook(() =>
    useCensusEmailRecipientLists({
      canManageGlobalRecipientLists: true,
      browserRuntime: defaultCensusEmailBrowserRuntime,
      bootstrapEnabled: false,
      enabled: false,
      user: { uid: 'synthetic-user' },
    })
  );
  const initialRecipients = result.current.recipients;
  await act(async () => {
    await result.current.createRecipientList('Synthetic');
    await result.current.renameActiveRecipientList('Synthetic renamed');
    await result.current.deleteRecipientList('synthetic-list');
  });
  expect(result.current.recipients).toEqual(initialRecipients);
  expect(result.current.recipientsSyncError).toContain('No se pudieron cargar');
  expect(result.current.isRecipientsSyncing).toBe(false);
});

it('retains the current selection if the bootstrap module cannot be loaded', async () => {
  const { result, rerender } = renderHook(
    (enabled: boolean) =>
      useCensusEmailRecipientLists({
        canManageGlobalRecipientLists: true,
        browserRuntime: defaultCensusEmailBrowserRuntime,
        bootstrapEnabled: enabled,
        enabled,
        user: null,
      }),
    { initialProps: false }
  );
  act(() => {
    result.current.setRecipients(['local@example.test']);
    result.current.setActiveRecipientListId('night');
  });
  rerender(true);
  await waitFor(() =>
    expect(result.current.recipientsSyncError).toContain('No se pudieron cargar')
  );
  expect(result.current.recipients).toEqual(['local@example.test']);
  expect(result.current.activeRecipientListId).toBe('night');
  expect(result.current.isRecipientsSyncing).toBe(false);
});

it('reports a deferred module failure and finishes syncing without acknowledging a write', async () => {
  const onSyncComplete = vi.fn();
  const onSyncState = vi.fn();
  renderHook(() =>
    useCensusEmailRecipientDeferredSyncEffect({
      enabled: true,
      canManageGlobalRecipientLists: true,
      recipientsReady: true,
      recipients: ['new@example.test'],
      lastRemoteRecipients: [],
      recipientLists: [
        {
          id: 'night',
          name: 'Noche',
          scope: 'global',
          description: null,
          recipients: [],
          updatedAt: '',
          updatedByUid: null,
          updatedByEmail: null,
        },
      ],
      activeRecipientListId: 'night',
      user: null,
      onSyncStart: vi.fn(),
      onSyncState,
      onSyncComplete,
    })
  );
  await waitFor(() => expect(onSyncComplete).toHaveBeenCalledTimes(1));
  expect(onSyncState).toHaveBeenCalledWith({
    recipientsSyncError: expect.stringContaining('No se pudieron cargar'),
    recipientsSource: null,
    lastRemoteRecipients: null,
  });
});
