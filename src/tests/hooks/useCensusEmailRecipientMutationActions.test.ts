// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useCensusEmailRecipientLists } from '@/features/census/email/hooks/useCensusEmailRecipientLists';
import { defaultCensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';

const api = vi.hoisted(() => ({
  executeCreateCensusRecipientList: vi.fn(),
  executeRenameCensusRecipientList: vi.fn(),
  executeDeleteCensusRecipientList: vi.fn(),
}));
vi.mock('@/features/census/email/use-cases/censusRecipientListUseCases', () => api);
vi.mock('@/services/storage/indexeddb/indexedDbSettingsService', () => ({ saveSettings: vi.fn() }));
const actor = { uid: 'test', email: 'nurse@example.com' };
const renderLists = () =>
  renderHook(() =>
    useCensusEmailRecipientLists({
      user: actor,
      browserRuntime: defaultCensusEmailBrowserRuntime,
      canManageGlobalRecipientLists: true,
      enabled: false,
      bootstrapEnabled: false,
    })
  );
const recipients = ['a@example.com'];
const first = { id: 'a', name: 'Primera', recipients };
const second = { id: 'b', name: 'Segunda', recipients: ['b@example.com'] };
const success = (data: unknown) => ({ status: 'success', data });

it('creates, renames and deletes only the intended list and selects the confirmed fallback', async () => {
  const { result } = renderLists();
  act(() => result.current.setRecipients(recipients));
  api.executeCreateCensusRecipientList
    .mockResolvedValueOnce(success(first))
    .mockResolvedValueOnce(success(second));
  await act(() => result.current.createRecipientList(first.name));
  expect(api.executeCreateCensusRecipientList).toHaveBeenCalledWith({
    actor,
    canManageGlobalRecipientLists: true,
    recipients,
    recipientLists: [],
    name: first.name,
  });
  expect(result.current).toMatchObject({
    recipients,
    activeRecipientListId: 'a',
    recipientLists: [first],
  });
  await act(() => result.current.createRecipientList(second.name));
  const renamed = { ...second, name: 'Turno' };
  api.executeRenameCensusRecipientList.mockResolvedValueOnce(success(renamed));
  await act(() => result.current.renameActiveRecipientList(renamed.name));
  expect(api.executeRenameCensusRecipientList).toHaveBeenCalledWith({
    actor,
    canManageGlobalRecipientLists: true,
    recipients: second.recipients,
    activeList: second,
    name: renamed.name,
  });
  expect(result.current).toMatchObject({
    activeRecipientListId: 'b',
    recipientLists: [renamed, first],
  });
  api.executeDeleteCensusRecipientList.mockResolvedValueOnce(success(first));
  await act(() => result.current.deleteRecipientList('b'));
  expect(api.executeDeleteCensusRecipientList).toHaveBeenCalledWith({
    listId: 'b',
    recipientLists: [renamed, first],
    canManageGlobalRecipientLists: true,
  });
  expect(result.current).toMatchObject({
    activeRecipientListId: 'a',
    recipients,
    recipientLists: [first],
    isRecipientsSyncing: false,
  });
});
it('keeps the local selection if deletion did not confirm a fallback', async () => {
  const { result } = renderLists();
  api.executeCreateCensusRecipientList.mockResolvedValueOnce(success(first));
  await act(() => result.current.createRecipientList(first.name));
  api.executeDeleteCensusRecipientList.mockResolvedValueOnce(success(null));
  await act(() => result.current.deleteRecipientList('a'));
  expect(result.current).toMatchObject({
    activeRecipientListId: 'a',
    recipients,
    recipientLists: [first],
    recipientsSyncError: expect.stringContaining('eliminar'),
  });
});
