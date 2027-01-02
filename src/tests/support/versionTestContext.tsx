import {
  render,
  renderHook,
  type RenderHookOptions,
  type RenderOptions,
} from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';
import { VersionContext, useVersion, type VersionContextType } from '@/context/VersionContext';
import { CURRENT_SCHEMA_VERSION } from '@/constants/version';

export const createTestVersionValue = (
  overrides: Partial<VersionContextType> = {}
): VersionContextType => ({
  isOutdated: false,
  appVersion: CURRENT_SCHEMA_VERSION,
  remoteVersion: null,
  updateReason: 'current',
  runtimeContract: null,
  availableBuildUpdate: null,
  isApplyingBuildUpdate: false,
  checkVersion: vi.fn(),
  checkRuntimeContract: vi.fn().mockResolvedValue(undefined),
  dismissBuildUpdate: vi.fn(),
  applyBuildUpdate: vi.fn().mockResolvedValue(undefined),
  forceUpdate: vi.fn(),
  ...overrides,
});

export type TestVersionSource = VersionContextType | (() => VersionContextType);

type Wrapper = NonNullable<RenderOptions['wrapper']>;

/** `src/tests/setup.ts` doubles VersionContext in DOM tests, and that double ignores providers. */
const AssertVersionReachesContext = ({ expected }: { expected: VersionContextType }) => {
  if (useVersion() !== expected) {
    throw new Error(
      "Add vi.unmock('@/context/VersionContext') to this test: useVersion is still mocked"
    );
  }
  return null;
};

export const createVersionWrapper = (version: TestVersionSource, Inner: Wrapper = React.Fragment) =>
  function VersionTestWrapper({ children }: { children: React.ReactNode }) {
    const value = typeof version === 'function' ? version() : version;
    return (
      <VersionContext.Provider value={value}>
        <AssertVersionReachesContext expected={value} />
        <Inner>{children}</Inner>
      </VersionContext.Provider>
    );
  };

export const createVersionRenderHook =
  (version: TestVersionSource, Inner?: Wrapper) =>
  <Result, Props>(callback: (props: Props) => Result, options?: RenderHookOptions<Props>) =>
    renderHook(callback, {
      ...options,
      wrapper: createVersionWrapper(version, options?.wrapper ?? Inner),
    });

export const createVersionRender =
  (version: TestVersionSource, Inner?: Wrapper) =>
  (element: React.ReactElement, options?: Omit<RenderOptions, 'queries'>) =>
    render(element, {
      ...options,
      wrapper: createVersionWrapper(version, options?.wrapper ?? Inner),
    });
