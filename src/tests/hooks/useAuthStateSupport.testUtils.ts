import { defaultAuditPort } from '@/application/ports/auditPort';
import { authStateLogger } from '@/hooks/hookLoggers';
import { useResolvedAuthBootstrap } from '@/hooks/useAuthStateSupport';
import * as authBootstrapState from '@/services/auth/authBootstrapState';
import * as authFallback from '@/services/auth/authFallback';
import * as authLogoutState from '@/services/auth/authLogoutState';
import * as operationalTelemetryOutcomeRecorder from '@/services/observability/operationalTelemetryOutcomeRecorder';
import * as operationalTelemetryRecorderModule from '@/services/observability/operationalTelemetryRecorder';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { useState } from 'react';
import type { ComponentType, PropsWithChildren } from 'react';
import type { AuthSessionState } from '@/types/authSessionTypes';

const mockWarn = vi.fn();
const mockInfo = vi.fn();
const mockIsAuthBootstrapPending = vi.fn();
const mockGetAuthBootstrapPendingAgeMs = vi.fn();
const mockClearAuthBootstrapPending = vi.fn();
const mockRestoreAuthBootstrapReturnTo = vi.fn();
const mockClearRecentManualLogout = vi.fn();
const mockHasRecentManualLogout = vi.fn();
const mockHasActiveFirebaseSession = vi.fn();
const mockRecordOperationalOutcome = vi.fn();
const mockRecordOperationalTelemetry = vi.fn();

const spies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  spies.push(
    vi.spyOn(authStateLogger, 'warn').mockImplementation((...args: unknown[]) => mockWarn(...args)),
    vi.spyOn(authStateLogger, 'info').mockImplementation((...args: unknown[]) => mockInfo(...args)),
    vi
      .spyOn(authBootstrapState, 'clearAuthBootstrapPending')
      .mockImplementation(() => mockClearAuthBootstrapPending()),
    vi
      .spyOn(authBootstrapState, 'getAuthBootstrapPendingAgeMs')
      .mockImplementation(() => mockGetAuthBootstrapPendingAgeMs()),
    vi
      .spyOn(authBootstrapState, 'isAuthBootstrapPending')
      .mockImplementation(() => mockIsAuthBootstrapPending()),
    vi
      .spyOn(authBootstrapState, 'restoreAuthBootstrapReturnTo')
      .mockImplementation(() => mockRestoreAuthBootstrapReturnTo()),
    vi.spyOn(authLogoutState, 'beginPendingLogout').mockImplementation(() => () => undefined),
    vi
      .spyOn(authLogoutState, 'clearRecentManualLogout')
      .mockImplementation(() => mockClearRecentManualLogout()),
    vi
      .spyOn(authLogoutState, 'hasRecentManualLogout')
      .mockImplementation(() => mockHasRecentManualLogout()),
    vi.spyOn(authLogoutState, 'markRecentManualLogout').mockImplementation(() => {}),
    vi.spyOn(authLogoutState, 'waitForPendingLogout').mockResolvedValue(undefined),
    vi
      .spyOn(authFallback, 'hasActiveFirebaseSession')
      .mockImplementation(() => mockHasActiveFirebaseSession()),
    vi.spyOn(defaultAuditPort, 'logUserLogout').mockResolvedValue(undefined),
    vi
      .spyOn(operationalTelemetryOutcomeRecorder, 'recordOperationalOutcome')
      .mockImplementation(((...args: unknown[]) =>
        mockRecordOperationalOutcome(
          ...args
        )) as typeof operationalTelemetryOutcomeRecorder.recordOperationalOutcome),
    vi
      .spyOn(operationalTelemetryRecorderModule, 'recordOperationalTelemetry')
      .mockImplementation(((...args: unknown[]) =>
        mockRecordOperationalTelemetry(
          ...args
        )) as typeof operationalTelemetryRecorderModule.recordOperationalTelemetry)
  );
});

afterEach(() => {
  while (spies.length > 0) {
    spies.pop()?.mockRestore();
  }
});

type ResolvedAuthBootstrapOptions = Parameters<typeof useResolvedAuthBootstrap>[0];

type RenderResolvedAuthBootstrapOptions = Omit<
  ResolvedAuthBootstrapOptions,
  'e2eBootstrapUser' | 'setSessionState' | 'setAuthLoading'
> & {
  e2eBootstrapUser?: ResolvedAuthBootstrapOptions['e2eBootstrapUser'];
  initialSessionState?: AuthSessionState;
  initialAuthLoading?: boolean;
  wrapper?: ComponentType<PropsWithChildren>;
};

export const authBootstrapTestMocks = {
  mockWarn,
  mockInfo,
  mockIsAuthBootstrapPending,
  mockGetAuthBootstrapPendingAgeMs,
  mockClearAuthBootstrapPending,
  mockRestoreAuthBootstrapReturnTo,
  mockClearRecentManualLogout,
  mockHasRecentManualLogout,
  mockHasActiveFirebaseSession,
  mockRecordOperationalOutcome,
  mockRecordOperationalTelemetry,
};

export const installResolvedAuthBootstrapTestLifecycle = (): void => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mockIsAuthBootstrapPending.mockReturnValue(false);
    mockGetAuthBootstrapPendingAgeMs.mockReturnValue(0);
    mockHasRecentManualLogout.mockReturnValue(false);
    mockHasActiveFirebaseSession.mockReturnValue(false);
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      get: () => true,
    });
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.clearAllTimers();
    vi.useRealTimers();
  });
};

export const flushBootstrapSetup = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
  await Promise.resolve();
};

export const renderResolvedAuthBootstrap = ({
  e2eBootstrapUser = null,
  resolveRedirectAuthSessionOutcome,
  resolveCurrentAuthSessionOutcome,
  onAuthSessionStateChange,
  initialSessionState = {
    status: 'unauthenticated',
    user: null,
  },
  initialAuthLoading = true,
  wrapper,
}: RenderResolvedAuthBootstrapOptions) =>
  renderHook(
    () => {
      const [sessionState, setSessionState] = useState<AuthSessionState>(initialSessionState);
      const [authLoading, setAuthLoading] = useState(initialAuthLoading);

      useResolvedAuthBootstrap({
        e2eBootstrapUser,
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
        setSessionState,
        setAuthLoading,
      });

      return { sessionState, authLoading };
    },
    { wrapper }
  );
