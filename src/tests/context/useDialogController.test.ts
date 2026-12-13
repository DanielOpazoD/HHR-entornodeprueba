// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useDialogController } from '@/context/ui/useDialogController';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

it('cancels replaced requests in the same render and ignores late answers', async () => {
  const { result } = renderHook(useDialogController);
  let first!: Promise<boolean>, second!: Promise<boolean>, third!: Promise<boolean>;
  act(() => {
    first = result.current.confirm({ message: 'A' });
    second = result.current.confirm({ message: 'B' });
  });
  await expect(first).resolves.toBe(false);
  const stale = result.current.handleDialogConfirm;
  act(() => {
    third = result.current.confirm({ message: 'C' });
  });
  act(stale);
  await expect(second).resolves.toBe(false);
  expect(result.current.dialog.message).toBe('C');
  act(result.current.handleDialogConfirm);
  await expect(third).resolves.toBe(true);
});

it('settles confirmations and alerts on replacement, session change and unmount', async () => {
  const { result, unmount } = renderHook(useDialogController);
  let first!: Promise<boolean>, notice!: Promise<void>, last!: Promise<boolean>;
  act(() => {
    first = result.current.confirm({ message: 'A' });
    notice = result.current.alert('Aviso');
    last = result.current.confirm({ message: 'B' });
  });
  await expect(first).resolves.toBe(false);
  await expect(notice).resolves.toBeUndefined();
  act(() => setSessionGeneration('test', 'synthetic'));
  try {
    await expect(last).resolves.toBe(false);
    expect(result.current.dialog.isOpen).toBe(false);
    act(() => {
      last = result.current.confirm({ message: 'C' });
    });
    unmount();
    await expect(last).resolves.toBe(false);
  } finally {
    setSessionGeneration(null);
  }
});
