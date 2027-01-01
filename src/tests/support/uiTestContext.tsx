import {
  render,
  renderHook,
  type RenderHookOptions,
  type RenderOptions,
} from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';
import { UIContext, type UIContextType } from '@/context/UIContext';

/** A UIContext double whose channels are spies; pass the ones a test asserts on as overrides. */
export const createTestUIValue = (overrides: Partial<UIContextType> = {}): UIContextType => ({
  notify: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
  dismiss: vi.fn(),
  dismissAll: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
  alert: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});

/**
 * `wrapper` for `render` / `renderHook`: the double reaches the code under test through the real
 * `UIContext`, so the test does not replace the `@/context/UIContext` module.
 */
export const createUIWrapper = (ui: UIContextType) =>
  function UITestWrapper({ children }: { children: React.ReactNode }) {
    return <UIContext.Provider value={ui}>{children}</UIContext.Provider>;
  };

/** testing-library's `renderHook` with the UIContext double already mounted around the hook. */
export const createUIRenderHook = (ui: UIContextType) => {
  const wrapper = createUIWrapper(ui);
  return <Result, Props>(
    callback: (props: Props) => Result,
    options?: Omit<RenderHookOptions<Props>, 'wrapper'>
  ) => renderHook(callback, { ...options, wrapper });
};

/** testing-library's `render` with the UIContext double already mounted around the element. */
export const createUIRender = (ui: UIContextType) => {
  const wrapper = createUIWrapper(ui);
  return (element: React.ReactElement, options?: Omit<RenderOptions, 'wrapper' | 'queries'>) =>
    render(element, { ...options, wrapper });
};
