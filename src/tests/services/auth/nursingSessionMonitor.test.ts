// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth';
import { MANAGED_ROLE_OPTIONS } from '@/shared/access/roleAccessMatrix';
import { watchNursingSession } from '@/services/auth/nursingSessionMonitor';

const lookup = vi.hoisted(() => ({ role: vi.fn(), clear: vi.fn() }));
vi.mock('@/services/auth/authRoleLookup', () => ({
  getDynamicRoleForEmail: lookup.role,
  clearRecentAuthRoleLookups: lookup.clear,
}));

describe('managed RUT session monitoring', () => {
  let stop: (() => void) | undefined;
  const user = (authTime = Date.now() / 1000) =>
    ({
      email: 'synthetic@accounts.hhr.invalid',
      getIdTokenResult: vi.fn().mockResolvedValue({ claims: { auth_time: authTime } }),
    }) as unknown as User;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-21T06:00:00Z'));
    vi.resetAllMocks();
  });
  afterEach(() => {
    stop?.();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(MANAGED_ROLE_OPTIONS)('keeps an authorized $role session open', async ({ role }) => {
    lookup.role.mockResolvedValue(role);
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(), revoked);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(lookup.role).toHaveBeenCalledTimes(2);
    expect(revoked).not.toHaveBeenCalled();
  });

  it('closes a session when the server denies access on a later check', async () => {
    lookup.role.mockResolvedValueOnce('admin').mockResolvedValueOnce(null);
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(), revoked);
    await vi.advanceTimersByTimeAsync(0);
    expect(revoked).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(revoked).toHaveBeenCalledOnce();
  });

  it.each([null, 'editor'])('closes a managed session with denied role %s', async role => {
    lookup.role.mockResolvedValue(role);
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(), revoked);
    await vi.advanceTimersByTimeAsync(0);
    expect(revoked).toHaveBeenCalledOnce();
  });

  it('keeps a valid session during a transient lookup failure but closes it at 12 hours', async () => {
    lookup.role.mockRejectedValue(new Error('temporary transport failure'));
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(Date.now() / 1000 - 43_140), revoked);
    await vi.advanceTimersByTimeAsync(0);
    expect(revoked).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(revoked).toHaveBeenCalledOnce();
  });

  const setVisibility = (state: DocumentVisibilityState) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('asks the server nothing while the tab is hidden and checks again on return', async () => {
    lookup.role.mockResolvedValueOnce('admin').mockResolvedValueOnce(null);
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(), revoked);
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.role).toHaveBeenCalledOnce();

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(lookup.role).toHaveBeenCalledOnce();
    expect(revoked).not.toHaveBeenCalled();

    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.clear).toHaveBeenCalledOnce();
    expect(lookup.role).toHaveBeenCalledTimes(2);
    expect(revoked).toHaveBeenCalledOnce();
  });

  it('still closes a hidden session at 12 hours', async () => {
    lookup.role.mockResolvedValue('admin');
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(Date.now() / 1000 - 43_140), revoked);
    await vi.advanceTimersByTimeAsync(0);
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lookup.role).toHaveBeenCalledOnce();
    expect(revoked).toHaveBeenCalledOnce();
  });

  it('ignores returning to the tab after detachment', async () => {
    lookup.role.mockResolvedValue('admin');
    stop = watchNursingSession(user(), vi.fn().mockResolvedValue(undefined));
    await vi.advanceTimersByTimeAsync(0);
    stop();
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.role).toHaveBeenCalledOnce();
  });

  it('queues a forced check that arrives while an initial check is still in flight', async () => {
    let resolveInitial: (role: string | null) => void = () => {};
    lookup.role
      .mockReturnValueOnce(new Promise<string | null>(resolve => (resolveInitial = resolve)))
      .mockResolvedValueOnce(null);
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(), revoked);
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.role).toHaveBeenCalledTimes(1);

    // Periodic interval fires while the initial role check is still pending.
    await vi.advanceTimersByTimeAsync(180_000);
    expect(lookup.role).toHaveBeenCalledTimes(1);

    resolveInitial('nurse_hospital');
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.clear).toHaveBeenCalledOnce();
    expect(lookup.role).toHaveBeenCalledTimes(2);
    expect(revoked).toHaveBeenCalledOnce();
  });

  it('throttles rapid alt-tab visibility returns within the 45s cooldown window', async () => {
    lookup.role.mockResolvedValue('admin');
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(), revoked);
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.role).toHaveBeenCalledTimes(1);

    // Returning within 45s of the last confirmed check does not trigger a duplicate read.
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(10_000);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.role).toHaveBeenCalledTimes(1);

    // Returning after 45s forces a fresh role check.
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(45_000);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.role).toHaveBeenCalledTimes(2);
  });

  it('backs off after transient lookup errors and resumes immediately on online', async () => {
    lookup.role.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('admin');
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(), revoked);
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.role).toHaveBeenCalledTimes(1);

    // Within the 120s backoff window, the 60s heartbeat does not hammer the server.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(lookup.role).toHaveBeenCalledTimes(1);

    // Regaining connectivity clears backoff and re-checks immediately.
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup.role).toHaveBeenCalledTimes(2);
    expect(revoked).not.toHaveBeenCalled();
  });

  it('ignores an obsolete denial and stops polling after detachment', async () => {
    let resolveRole: (role: null) => void = () => {};
    lookup.role.mockReturnValue(new Promise<null>(resolve => (resolveRole = resolve)));
    const revoked = vi.fn().mockResolvedValue(undefined);
    stop = watchNursingSession(user(), revoked);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    resolveRole(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(revoked).not.toHaveBeenCalled();
    expect(lookup.role).toHaveBeenCalledOnce();
  });
});
