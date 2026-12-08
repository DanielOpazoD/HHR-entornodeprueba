// @vitest-environment jsdom
import {
  authBootstrapTestMocks,
  flushBootstrapSetup,
  installResolvedAuthBootstrapTestLifecycle,
  renderResolvedAuthBootstrap,
} from './useAuthStateSupport.testUtils';
import {
  useDetailedStaffingManagement,
  useShiftStaffManagement,
} from '@/features/census/hooks/useShiftStaffManagement';
import { DailyRecordFreshnessGateError } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { AuthSessionState } from '@/types/authSessionTypes';
import type { DailyRecordStaffingDetailsV1 } from '@/types/domain/dailyRecordStaffingDetails';
import { act, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('staffingWriteRejections', () => {
  const record = DataFactory.createMockDailyRecord('2026-04-03');
  const refusal = () => new DailyRecordFreshnessGateError('Estamos verificando los últimos datos.');
  const detail: DailyRecordStaffingDetailsV1 = {
    day: { nurses: [], tens: [] },
    night: { nurses: [], tens: [] },
  };
  const flushRejections = () => new Promise(resolve => setTimeout(resolve, 0));

  describe('a refused staffing write', () => {
    const unhandled = vi.fn();

    beforeEach(() => {
      unhandled.mockClear();
      process.on('unhandledRejection', unhandled);
    });

    afterEach(() => {
      process.off('unhandledRejection', unhandled);
    });

    it.each(['nurse', 'tens'] as const)(
      'leaves no rejection behind from the %s selector and lets it retry',
      async role => {
        const patch = vi.fn<() => Promise<void>>().mockRejectedValueOnce(refusal());
        patch.mockResolvedValue(undefined);
        const select = renderHook(() => useShiftStaffManagement(record, patch)).result.current
          .updateShiftStaff;

        select(role, 'day', 0, 'Persona Sintética');
        await flushRejections();
        expect(unhandled).not.toHaveBeenCalled();

        select(role, 'day', 0, 'Persona Sintética');
        await flushRejections();
        expect(patch).toHaveBeenCalledTimes(2);
      }
    );

    it('still tells the staffing modal that its save failed', async () => {
      const patch = vi.fn<() => Promise<void>>().mockRejectedValue(refusal());
      const { result } = renderHook(() => useDetailedStaffingManagement(record, patch));

      await expect(result.current.updateDetailedStaffing(detail)).rejects.toThrow(
        DailyRecordFreshnessGateError
      );
    });
  });
});

describe('useAuthStateSupport.lifecycle', () => {
  describe('auth bootstrap lifecycle', () => {
    installResolvedAuthBootstrapTestLifecycle();
    it.each(['redirect', 'current'] as const)(
      'does not subscribe after unmount during %s',
      async stage => {
        type Outcome = ApplicationOutcome<AuthSessionState | null>;
        let finish!: (value: Outcome) => void;
        const pending = new Promise<Outcome>(resolve => {
          finish = resolve;
        });
        const empty = { status: 'success', data: null, issues: [] } as Outcome;
        const subscribe = vi.fn(() => vi.fn());
        const hook = renderResolvedAuthBootstrap({
          resolveRedirectAuthSessionOutcome: vi.fn(() =>
            stage === 'redirect' ? pending : Promise.resolve(empty)
          ),
          resolveCurrentAuthSessionOutcome: vi.fn(() =>
            stage === 'current' ? pending : Promise.resolve(empty)
          ),
          onAuthSessionStateChange: subscribe,
        });
        await act(flushBootstrapSetup);
        hook.unmount();
        await act(async () => {
          finish(empty);
          await flushBootstrapSetup();
        });
        expect(subscribe).not.toHaveBeenCalled();
      }
    );
    it('keeps one subscription in StrictMode across rerenders and removes it on unmount', async () => {
      const unsubscribe = vi.fn();
      const subscribe = vi.fn(() => unsubscribe);
      const hook = renderResolvedAuthBootstrap({
        wrapper: StrictMode,
        resolveRedirectAuthSessionOutcome: vi
          .fn()
          .mockResolvedValue({ status: 'success', data: null, issues: [] }),
        resolveCurrentAuthSessionOutcome: vi
          .fn()
          .mockResolvedValue({ status: 'success', data: null, issues: [] }),
        onAuthSessionStateChange: subscribe,
      });
      await act(flushBootstrapSetup);
      hook.rerender();
      await act(flushBootstrapSetup);
      expect(subscribe).toHaveBeenCalledTimes(1);
      hook.unmount();
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });
  });
});

describe('useAuthStateSupport.sessionResolution', () => {
  // @flake-safe Covered by the shared fake-timer lifecycle in useAuthStateSupport.testUtils.
  describe('useResolvedAuthBootstrap session resolution', () => {
    installResolvedAuthBootstrapTestLifecycle();

    it('hydrates the current firebase session before the auth observer resolves', async () => {
      const onAuthSessionStateChange = vi.fn(() => () => {});
      const resolveRedirectAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });
      const resolveCurrentAuthSessionOutcome = vi.fn().mockResolvedValue({
        status: 'success',
        data: {
          status: 'authorized',
          user: {
            uid: 'existing-1',
            email: 'existing@hospital.cl',
            displayName: 'Existing Session',
            role: 'admin',
          },
        },
        issues: [],
      });

      const { result } = renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
      });

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.authLoading).toBe(false);
      expect(result.current.sessionState).toEqual(
        expect.objectContaining({
          status: 'authorized',
          user: expect.objectContaining({
            uid: 'existing-1',
          }),
        })
      );
      expect(authBootstrapTestMocks.mockRecordOperationalOutcome).toHaveBeenCalledWith(
        'auth',
        'current_session_resolution',
        expect.objectContaining({ status: 'success' }),
        expect.objectContaining({ allowSuccess: true })
      );
    });

    it('resolves immediately to unauthenticated when no persisted session hints exist', async () => {
      const onAuthSessionStateChange = vi.fn(() => () => {});
      const resolveRedirectAuthSessionOutcome = vi
        .fn<() => Promise<ApplicationOutcome<AuthSessionState | null>>>()
        .mockResolvedValue({
          status: 'success',
          data: null,
          issues: [],
        });
      const resolveCurrentAuthSessionOutcome = vi
        .fn<() => Promise<ApplicationOutcome<AuthSessionState | null>>>()
        .mockResolvedValue({
          status: 'success',
          data: null,
          issues: [],
        });

      const { result } = renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
        initialSessionState: {
          status: 'authenticating',
          user: null,
        },
      });

      await act(async () => {
        await Promise.resolve();
      });

      await vi.waitFor(() => {
        expect(result.current.authLoading).toBe(false);
        expect(result.current.sessionState).toEqual({
          status: 'unauthenticated',
          user: null,
        });
      });
      expect(authBootstrapTestMocks.mockClearAuthBootstrapPending).toHaveBeenCalled();
    });

    it('does not resolve immediately to unauthenticated during same-tab session rehydration', async () => {
      window.sessionStorage.setItem('hhr_logged_this_session', 'true');
      const onAuthSessionStateChange = vi.fn(() => () => {});
      const resolveRedirectAuthSessionOutcome = vi
        .fn<() => Promise<ApplicationOutcome<AuthSessionState | null>>>()
        .mockResolvedValue({
          status: 'success',
          data: null,
          issues: [],
        });
      const resolveCurrentAuthSessionOutcome = vi
        .fn<() => Promise<ApplicationOutcome<AuthSessionState | null>>>()
        .mockResolvedValue({
          status: 'success',
          data: null,
          issues: [],
        });

      const { result, unmount } = renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
        initialSessionState: {
          status: 'authenticating',
          user: null,
        },
      });

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.authLoading).toBe(true);
      expect(result.current.sessionState).toEqual({
        status: 'authenticating',
        user: null,
      });
      unmount();
      vi.clearAllTimers();
    });

    it('applies a failed current-session resolution immediately when it already includes an auth terminal state', async () => {
      const onAuthSessionStateChange = vi.fn(() => () => {});
      const resolveRedirectAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });
      const resolveCurrentAuthSessionOutcome = vi.fn().mockResolvedValue({
        status: 'failed',
        data: {
          status: 'auth_error',
          user: null,
          error: {
            code: 'auth_session_state_resolution_failed',
            message: 'No se pudo resolver la sesion actual.',
            userSafeMessage: 'No se pudo resolver la sesion actual.',
            retryable: true,
            severity: 'warning',
          },
        },
        issues: [
          {
            kind: 'unknown',
            code: 'auth_session_state_resolution_failed',
            message: 'No se pudo resolver la sesion actual.',
          },
        ],
        reason: 'auth_session_state_resolution_failed',
        retryable: true,
        severity: 'warning',
      });

      const { result } = renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
        initialSessionState: {
          status: 'authenticating',
          user: null,
        },
      });

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.authLoading).toBe(false);
      expect(result.current.sessionState).toEqual(
        expect.objectContaining({
          status: 'auth_error',
          error: expect.objectContaining({
            code: 'auth_session_state_resolution_failed',
          }),
        })
      );
    });

    it('ignores a transient unauthenticated auth event while a persisted Firebase session still exists', async () => {
      window.sessionStorage.setItem('firebase:authUser:test:[DEFAULT]', '{"uid":"abc"}');

      const onAuthSessionStateChange = vi.fn(
        (callback: (sessionState: AuthSessionState) => void | Promise<void>) => {
          setTimeout(() => {
            void callback({
              status: 'unauthenticated',
              user: null,
            });
          }, 10);
          setTimeout(() => {
            void callback({
              status: 'authorized',
              user: {
                uid: 'persisted-1',
                email: 'persisted@hospital.cl',
                displayName: 'Persisted Session',
                role: 'admin',
              },
            });
          }, 100);
          return () => {};
        }
      );
      const resolveRedirectAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });
      const resolveCurrentAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });

      const { result } = renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
        initialSessionState: {
          status: 'authenticating',
          user: null,
        },
      });

      await act(async () => {
        await flushBootstrapSetup();
        await vi.advanceTimersByTimeAsync(150);
      });

      expect(result.current.authLoading).toBe(false);
      expect(result.current.sessionState).toEqual(
        expect.objectContaining({
          status: 'authorized',
          user: expect.objectContaining({ uid: 'persisted-1' }),
        })
      );
    });

    it('suppresses the duplicate initial observer auth_error echo so the same error is not alerted twice', async () => {
      const authErrorState: AuthSessionState = {
        status: 'auth_error',
        user: null,
        error: {
          code: 'auth_role_unavailable',
          message: 'Role lookup failed',
          userSafeMessage: 'No se pudo validar tu sesión.',
          retryable: true,
        },
      };
      const onAuthSessionStateChange = vi.fn(
        (callback: (state: AuthSessionState) => void | Promise<void>) => {
          void callback(authErrorState);
          return () => {};
        }
      );
      const resolveRedirectAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });
      const resolveCurrentAuthSessionOutcome = vi.fn().mockResolvedValue({
        status: 'failed',
        data: authErrorState,
        issues: [{ kind: 'unknown', message: 'No se pudo validar tu sesión.' }],
      });

      renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
      });

      await act(async () => {
        await flushBootstrapSetup();
      });

      expect(authBootstrapTestMocks.mockRecordOperationalOutcome).toHaveBeenCalledWith(
        'auth',
        'current_session_resolution',
        expect.objectContaining({ status: 'failed' }),
        expect.objectContaining({ allowSuccess: true })
      );
      expect(authBootstrapTestMocks.mockRecordOperationalTelemetry).not.toHaveBeenCalledWith(
        expect.objectContaining({ operation: 'session_state_change' }),
        expect.anything()
      );
    });
  });
});

describe('useAuthStateSupport.timeout', () => {
  // @flake-safe Covered by the shared fake-timer lifecycle in useAuthStateSupport.testUtils.
  describe('useResolvedAuthBootstrap timeout handling', () => {
    installResolvedAuthBootstrapTestLifecycle();

    it('cancels the safety timeout once auth state resolves', async () => {
      window.sessionStorage.setItem('firebase:authUser:test:[DEFAULT]', '{"uid":"persisted"}');

      const onAuthSessionStateChange = vi.fn(
        (callback: (sessionState: AuthSessionState) => void | Promise<void>) => {
          setTimeout(() => {
            void callback({
              status: 'authorized',
              user: {
                uid: 'specialist-1',
                email: 'specialist@hospital.cl',
                displayName: 'Especialista',
                role: 'doctor_specialist',
              },
            });
          }, 100);
          return () => {};
        }
      );

      const resolveRedirectAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });
      const resolveCurrentAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });

      const { result } = renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
      });

      await act(async () => {
        await flushBootstrapSetup();
        await vi.advanceTimersByTimeAsync(200);
      });

      expect(result.current.authLoading).toBe(false);
      expect(result.current.sessionState.status).toBe('authorized');

      await act(async () => {
        await flushBootstrapSetup();
        await vi.advanceTimersByTimeAsync(16000);
      });

      expect(authBootstrapTestMocks.mockWarn).not.toHaveBeenCalledWith(
        expect.stringContaining('Auth initialization timed out'),
        expect.anything()
      );
      expect(authBootstrapTestMocks.mockRecordOperationalOutcome).toHaveBeenCalledWith(
        'auth',
        'redirect_resolution',
        expect.objectContaining({ status: 'success' }),
        expect.objectContaining({ allowSuccess: true })
      );
    });

    it('forces auth loading completion on bootstrap timeout', async () => {
      window.sessionStorage.setItem('firebase:authUser:test:[DEFAULT]', '{"uid":"persisted"}');
      authBootstrapTestMocks.mockHasActiveFirebaseSession.mockReturnValue(true);

      const onAuthSessionStateChange = vi.fn(() => () => {});
      const resolveRedirectAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });
      const resolveCurrentAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });

      const { result } = renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(16000);
      });

      expect(result.current.authLoading).toBe(false);
      expect(authBootstrapTestMocks.mockInfo).toHaveBeenCalledWith(
        expect.stringContaining('Auth initialization timed out'),
        expect.anything()
      );
      expect(authBootstrapTestMocks.mockRecordOperationalTelemetry).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'auth',
          operation: 'bootstrap_timeout',
          status: 'degraded',
          runtimeState: 'recoverable',
          context: expect.objectContaining({
            budgetProfile: 'default',
            pendingAgeMs: 0,
          }),
        })
      );
    });

    it('revalidates the current session on timeout before falling back to unauthenticated', async () => {
      window.sessionStorage.setItem('firebase:authUser:test:[DEFAULT]', '{"uid":"persisted"}');
      authBootstrapTestMocks.mockHasActiveFirebaseSession.mockReturnValue(true);

      const onAuthSessionStateChange = vi.fn(() => () => {});
      const resolveRedirectAuthSessionOutcome = vi
        .fn()
        .mockResolvedValue({ status: 'success', data: null, issues: [] });
      const resolveCurrentAuthSessionOutcome = vi
        .fn()
        .mockResolvedValueOnce({ status: 'success', data: null, issues: [] })
        .mockResolvedValueOnce({
          status: 'success',
          data: {
            status: 'authorized',
            user: {
              uid: 'persisted-1',
              email: 'persisted@hospital.cl',
              displayName: 'Persisted Session',
              role: 'admin',
            },
          },
          issues: [],
        });

      const { result } = renderResolvedAuthBootstrap({
        resolveRedirectAuthSessionOutcome,
        resolveCurrentAuthSessionOutcome,
        onAuthSessionStateChange,
        initialSessionState: {
          status: 'authenticating',
          user: null,
        },
      });

      await act(async () => {
        await flushBootstrapSetup();
        await vi.advanceTimersByTimeAsync(16000);
        await Promise.resolve();
      });

      expect(result.current.authLoading).toBe(false);
      expect(result.current.sessionState).toEqual(
        expect.objectContaining({
          status: 'authorized',
          user: expect.objectContaining({ uid: 'persisted-1' }),
        })
      );
      expect(resolveCurrentAuthSessionOutcome).toHaveBeenCalledTimes(2);
      expect(authBootstrapTestMocks.mockRecordOperationalOutcome).toHaveBeenCalledWith(
        'auth',
        'timeout_current_session_resolution',
        expect.objectContaining({ status: 'success' }),
        expect.objectContaining({ allowSuccess: true })
      );
    });
  });
});
