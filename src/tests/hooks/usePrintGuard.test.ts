// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { usePrintGuard } from '@/hooks/usePrintGuard';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

it('rejects superseded print requests after a selection, session or dialog change', () => {
  const view = renderHook(usePrintGuard, { initialProps: 'A' });
  const first = view.result.current();
  const second = view.result.current();
  expect(first()).toBe(false);
  expect(second()).toBe(true);
  view.rerender('B');
  expect(second()).toBe(false);
  const pending = view.result.current();
  try {
    act(() => setSessionGeneration('test', 'synthetic'));
    expect(pending()).toBe(false);
    const last = view.result.current();
    view.unmount();
    expect(last()).toBe(false);
  } finally {
    setSessionGeneration(null);
  }
});
