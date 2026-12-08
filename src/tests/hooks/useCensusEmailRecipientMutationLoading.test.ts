// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { defaultCensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import { useCensusEmailRecipientLists } from '@/features/census/email/hooks/useCensusEmailRecipientLists';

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
