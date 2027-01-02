// @vitest-environment jsdom
import { act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useCensusEmail } from '@/features/census/email/hooks/useCensusEmail';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { createTestUIValue, createUIRenderHook } from '@/tests/support/uiTestContext';

const storage = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  load: vi.fn(),
  save: vi.fn(),
}));
// These flows never reach a dialog or a toast: any call fails the test, as an absent channel did.
const unexpectedUICall = () => {
  throw new Error('Unexpected UI call');
};
const renderHook = createUIRenderHook(
  createTestUIValue({
    confirm: unexpectedUICall,
    warning: unexpectedUICall,
    error: unexpectedUICall,
  })
);
vi.mock('@/services/storage/indexeddb/indexedDbSettingsService', () => ({
  getSetting: async (key: string, fallback: unknown) => storage.settings.get(key) ?? fallback,
  saveSettings: async (values: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(values)) storage.settings.set(key, value);
    return 'indexeddb';
  },
}));
vi.mock('@/features/census/email/services/emailRecipientListService', () => ({
  CENSUS_GLOBAL_EMAIL_RECIPIENT_LIST: { id: 'a', name: 'A' },
  getGlobalEmailRecipientListsWithResult: storage.load,
  saveGlobalEmailRecipientListWithResult: storage.save,
}));

const edited = ['keep@example.invalid'];
const initial = [...edited, 'remove@example.invalid'];
const other = ['night@example.invalid'];
const user = { uid: 'synthetic', role: 'admin' };
const tick = async (ms = 0) =>
  act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(ms);
    await vi.dynamicImportSettled();
  });

beforeEach(() => {
  vi.useFakeTimers();
  storage.settings.clear();
  const lists = [
    { id: 'a', name: 'A', recipients: initial },
    { id: 'b', name: 'B', recipients: other },
  ];
  storage.load.mockImplementation(async () => ({
    status: 'success',
    data: structuredClone(lists),
    issues: [],
  }));
  storage.save.mockImplementation(async ({ listId, recipients }) => {
    const list = lists.find(item => item.id === listId);
    if (!list) throw new Error('Unexpected list');
    list.recipients = recipients;
    return { status: 'success', issues: [] };
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

const edit = async () => {
  const { result } = renderHook(() =>
    useCensusEmail({
      record: null,
      currentDateString: '2026-01-03',
      selectedYear: 2026,
      selectedMonth: 0,
      selectedDay: 3,
      nurseSignature: '',
      user,
      role: user.role,
    })
  );
  await tick();
  act(() => {
    result.current.setShowEmailConfig(true);
  });
  await tick();
  expect(result.current.recipients).toEqual(initial);
  act(() => {
    result.current.setRecipients(edited);
  });
  return result;
};

it.each([0, 100, 249, 250, 300])('confirms a removal at %i ms exactly once', async ms => {
  const result = await edit();
  await tick(ms);
  const reads = storage.load.mock.calls.length;
  act(() => {
    result.current.setShowEmailConfig(false);
  });
  await tick(500);
  expect(result.current.showEmailConfig).toBe(false);
  expect(storage.load).toHaveBeenCalledTimes(reads);
  expect(storage.save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ listId: 'a', recipients: edited }),
    expect.objectContaining({ id: 'a', recipients: initial })
  );
  act(() => {
    result.current.setShowEmailConfig(true);
  });
  await tick();
  expect(result.current.recipients).toEqual(edited);
});

it('flushes the original list before switching, including the cached selection', async () => {
  const result = await edit();
  act(() => {
    result.current.setActiveRecipientListId('b');
  });
  await tick(500);
  expect(result.current.recipients).toEqual(other);
  act(() => {
    result.current.setActiveRecipientListId('a');
  });
  await tick();
  expect(result.current.recipients).toEqual(edited);
  expect(storage.save).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ listId: 'a', recipients: edited }),
    expect.objectContaining({ id: 'a', recipients: initial })
  );
});

it('keeps the draft after a failed close and retries on the next confirmation', async () => {
  const result = await edit();
  storage.save.mockRejectedValueOnce(new Error('offline'));
  act(() => {
    result.current.setShowEmailConfig(false);
  });
  await tick(500);
  expect(result.current.showEmailConfig).toBe(true);
  expect(result.current.recipientsSyncError).toBeTruthy();
  expect(storage.settings.get('censusEmailRecipients')).toEqual(edited);
  act(() => {
    result.current.setShowEmailConfig(false);
  });
  await tick();
  expect(result.current.showEmailConfig).toBe(false);
  expect(storage.save).toHaveBeenCalledTimes(2);
});

it('keeps a local draft across close and reopen without silently publishing it', async () => {
  const result = await edit();
  storage.save.mockRejectedValueOnce(new Error('offline'));
  act(() => {
    result.current.setShowEmailConfig(false);
  });
  await tick(500);
  const reads = storage.load.mock.calls.length;
  act(() => {
    result.current.setShowEmailConfig(false, true);
  });
  await tick(500);
  expect(result.current.showEmailConfig).toBe(false);
  act(() => {
    result.current.setShowEmailConfig(true);
  });
  await tick(500);
  expect(storage.settings.get('censusEmailRecipients')).toEqual(edited);
  expect(result.current.recipients).toEqual(edited);
  expect(storage.load).toHaveBeenCalledTimes(reads);
  expect(storage.save).toHaveBeenCalledTimes(1);
  act(() => {
    result.current.setShowEmailConfig(false);
  });
  await tick();
  expect(result.current.showEmailConfig).toBe(false);
  expect(storage.save).toHaveBeenCalledTimes(2);
});

it('shares a slow save with confirmation and ignores its result after a session change', async () => {
  const result = await edit();
  let finish!: () => void;
  storage.save.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = () => resolve({ status: 'success', issues: [] });
      })
  );
  await tick(260);
  act(() => {
    result.current.setShowEmailConfig(false);
  });
  await tick();
  expect(result.current.showEmailConfig).toBe(true);
  expect(storage.save).toHaveBeenCalledTimes(1);
  act(() => setSessionGeneration('synthetic-replacement'));
  await tick();
  finish();
  await tick();
  expect(result.current.recipients).not.toEqual(edited);
  act(() => setSessionGeneration(null));
});

it('preserves the draft and requires explicit review before applying only the local changes', async () => {
  const result = await edit();
  const extra = 'added@example.invalid';
  const remote = { id: 'a', name: 'A', recipients: [initial[0], 'remote@example.invalid'] };
  storage.save.mockResolvedValueOnce({
    status: 'failed',
    data: { saved: false, conflict: remote },
    issues: [{ kind: 'conflict', message: 'Lista modificada' }],
  });
  act(() => result.current.setRecipients([...initial, extra]));
  await tick(350);
  expect(result.current.recipients).toEqual([...initial, extra]);
  expect(result.current.recipientReview?.shared).toEqual(remote);
  expect(result.current.emailBlockedReason).toMatch(/destinatarios/i);
  await tick(500);
  expect(storage.save).toHaveBeenCalledTimes(1);
  act(() => result.current.recipientReview?.resolve(true));
  await tick(300);
  expect(result.current.recipients).toEqual([...remote.recipients, extra]);
  expect(storage.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ recipients: [...remote.recipients, extra] }),
    remote
  );
  expect(result.current.recipientReview).toBeUndefined();
});

it('keeps the active list and its draft when a selection is attempted during conflict review', async () => {
  const result = await edit();
  storage.save.mockResolvedValueOnce({
    status: 'failed',
    data: { saved: false, conflict: { id: 'a', name: 'A', recipients: other } },
    issues: [{ kind: 'conflict', message: 'Lista modificada' }],
  });
  await tick(350);
  expect(result.current.recipientReview).toBeDefined();
  act(() => {
    result.current.setActiveRecipientListId('b');
  });
  await tick(500);
  expect(result.current.activeRecipientListId).toBe('a');
  expect(result.current.recipients).toEqual(edited);
  expect(result.current.recipientReview).toBeDefined();
  expect(storage.save).toHaveBeenCalledOnce();
});

it('keeps a deleted list closed to writes and identifies the replacement before switching', async () => {
  const result = await edit();
  storage.save.mockResolvedValueOnce({
    status: 'failed',
    data: { saved: false, conflict: null },
    issues: [{ kind: 'conflict', message: 'Eliminada' }],
  });
  await tick(350);
  expect(result.current.recipientReview?.fallbackName).toBe('B');
  expect(result.current.recipients).toEqual(edited);
  act(() => result.current.recipientReview?.resolve(false));
  await tick(350);
  expect(result.current.activeRecipientListId).toBe('b');
  expect(result.current.recipients).toEqual(other);
  expect(storage.save).toHaveBeenCalledTimes(1);
});

it('reviews a second conflict against the new version and allows discarding a local removal', async () => {
  const result = await edit();
  const first = { id: 'a', name: 'Revisada', recipients: [...initial, ...other] };
  const latest = { ...first, recipients: [...first.recipients, 'last@example.invalid'] };
  for (const conflict of [first, latest]) {
    storage.save.mockResolvedValueOnce({
      status: 'failed',
      data: { saved: false, conflict },
      issues: [{ kind: 'conflict', message: 'Modificada' }],
    });
  }
  await tick(350);
  expect(result.current.recipientReview?.removed).toEqual([initial[1]]);
  act(() => result.current.recipientReview?.resolve(true));
  await tick(350);
  expect(storage.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ recipients: [...edited, ...other] }),
    first
  );
  expect(result.current.recipientReview?.shared).toEqual(latest);
  act(() => result.current.recipientReview?.resolve(false));
  await tick(350);
  expect(result.current.recipients).toEqual(latest.recipients);
  expect(storage.save).toHaveBeenCalledTimes(2);
});
