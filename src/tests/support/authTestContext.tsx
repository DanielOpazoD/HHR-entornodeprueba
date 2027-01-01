import {
  render,
  renderHook,
  type RenderHookOptions,
  type RenderOptions,
} from '@testing-library/react';
import React from 'react';
import { vi } from 'vitest';
import { AuthContext, useAuth, type AuthContextType, type AuthUser } from '@/context/AuthContext';

/** A signed-in user with only the fields the test cares about; the rest is empty. */
export const createTestAuthUser = (overrides: Partial<AuthUser> = {}): AuthUser => ({
  uid: 'synthetic-user',
  email: null,
  displayName: null,
  ...overrides,
});

/**
 * An AuthContext double: nobody signed in, `viewer` role, remote sync off. Nothing is derived
 * from the overrides (a role does not set `isEditor`, nor a user `isAuthenticated`), so a test
 * states every field its result depends on.
 */
export const createTestAuthValue = (overrides: Partial<AuthContextType> = {}): AuthContextType => ({
  sessionState: { status: 'unauthenticated', user: null },
  authRuntime: {
    sessionStatus: 'unauthenticated',
    authLoading: false,
    isFirebaseConnected: false,
    isOnline: true,
    bootstrapPending: false,
    pendingAgeMs: 0,
    budgetProfile: 'default',
    timeoutMs: 0,
    runtimeState: 'ok',
    issues: [],
  },
  currentUser: null,
  authorizedUser: null,
  role: 'viewer',
  isLoading: false,
  isAuthenticated: false,
  isAuthorizedSession: false,
  isAnonymousSignature: false,
  isUnauthorized: false,
  isEditor: false,
  isViewer: false,
  isFirebaseConnected: false,
  remoteSyncStatus: 'local_only',
  remoteSyncState: { mode: 'local_only', reason: 'auth_unavailable' },
  signOut: vi.fn().mockResolvedValue(undefined),
  ...overrides,
});

/** A fixed value, or a function read on every render/rerender for tests that change the session. */
export type TestAuthSource = AuthContextType | (() => AuthContextType);

type Wrapper = NonNullable<RenderOptions['wrapper']>;

/** `src/tests/setup.ts` doubles the auth module in DOM tests, and that double ignores providers. */
const AssertAuthReachesUseAuth = ({ expected }: { expected: AuthContextType }) => {
  if (useAuth() !== expected) {
    throw new Error("Add vi.unmock('@/context/AuthContext') to this test: useAuth is still mocked");
  }
  return null;
};

/**
 * `wrapper` for `render` / `renderHook`: the double reaches the code under test through the real
 * `AuthContext`. `Inner` goes inside it, e.g. `createUIWrapper(ui)` or a query client wrapper.
 * The test file must call `vi.unmock('@/context/AuthContext')`.
 */
export const createAuthWrapper = (auth: TestAuthSource, Inner: Wrapper = React.Fragment) =>
  function AuthTestWrapper({ children }: { children: React.ReactNode }) {
    const value = typeof auth === 'function' ? auth() : auth;
    return (
      <AuthContext.Provider value={value}>
        <AssertAuthReachesUseAuth expected={value} />
        <Inner>{children}</Inner>
      </AuthContext.Provider>
    );
  };

/** testing-library's `renderHook` inside the AuthContext double; a call's `wrapper` goes inside. */
export const createAuthRenderHook =
  (auth: TestAuthSource, Inner?: Wrapper) =>
  <Result, Props>(callback: (props: Props) => Result, options?: RenderHookOptions<Props>) =>
    renderHook(callback, {
      ...options,
      wrapper: createAuthWrapper(auth, options?.wrapper ?? Inner),
    });

/** testing-library's `render` inside the AuthContext double; a call's `wrapper` goes inside. */
export const createAuthRender =
  (auth: TestAuthSource, Inner?: Wrapper) =>
  (element: React.ReactElement, options?: Omit<RenderOptions, 'queries'>) =>
    render(element, { ...options, wrapper: createAuthWrapper(auth, options?.wrapper ?? Inner) });
