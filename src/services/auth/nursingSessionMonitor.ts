import type { User } from 'firebase/auth';
import { isManagedUserRole } from '@/shared/access/roleAccessMatrix';
import { clearRecentAuthRoleLookups, getDynamicRoleForEmail } from './authRoleLookup';

const HEARTBEAT_INTERVAL_MS = 60_000;
const STEADY_CHECK_INTERVAL_MS = 180_000;
const VISIBILITY_RETURN_COOLDOWN_MS = 45_000;
const ERROR_BACKOFF_INITIAL_MS = 120_000;
const ERROR_BACKOFF_MAX_MS = 480_000;

type CheckTrigger = 'initial' | 'heartbeat' | 'visibility' | 'online';

/** Backend rules deny revoked versions immediately; this also closes a connected stale UI. */
export const watchNursingSession = (user: User, onRevoked: () => Promise<void>): (() => void) => {
  let active = true;
  let checking = false;
  let checkStartedAt = 0;
  let pendingForceCheck = false;
  let expiresAt = 0;
  let lastConfirmedAt = 0;
  let consecutiveFailures = 0;
  let nextRetryAfter = 0;

  const check = async (trigger: CheckTrigger = 'initial') => {
    if (!active) return;
    const now = Date.now();
    if (checking) {
      if (
        trigger === 'visibility' ||
        trigger === 'online' ||
        (trigger === 'heartbeat' && now - checkStartedAt >= STEADY_CHECK_INTERVAL_MS)
      ) {
        pendingForceCheck = true;
      }
      return;
    }
    checking = true;
    checkStartedAt = now;
    try {
      if (!expiresAt) {
        const token = await user.getIdTokenResult();
        const authTime = Number(token.claims.auth_time);
        expiresAt = Number.isFinite(authTime) ? (authTime + 43200) * 1000 : 1;
      }
      if (!active) return;
      const currentTime = Date.now();
      if (currentTime >= expiresAt) {
        await onRevoked();
        return;
      }
      // A hidden tab edits nothing and the server rejects a revoked account anyway; check on return.
      if (document.visibilityState === 'hidden') return;
      if (trigger !== 'initial' && currentTime < nextRetryAfter) return;
      if (
        trigger === 'heartbeat' &&
        lastConfirmedAt > 0 &&
        currentTime - lastConfirmedAt < STEADY_CHECK_INTERVAL_MS
      ) {
        return;
      }
      if (
        trigger === 'visibility' &&
        lastConfirmedAt > 0 &&
        currentTime - lastConfirmedAt < VISIBILITY_RETURN_COOLDOWN_MS
      ) {
        return;
      }
      // Bootstrap just validated this session. Reuse only the existing short-lived
      // lookup (or join it in flight); periodic revocation checks still force a read.
      if (trigger !== 'initial') clearRecentAuthRoleLookups();
      const role = await getDynamicRoleForEmail(user.email || '');
      if (!active) return;
      consecutiveFailures = 0;
      nextRetryAfter = 0;
      lastConfirmedAt = Date.now();
      if (!isManagedUserRole(role ?? undefined)) await onRevoked();
    } catch {
      // Transient transport failures do not discard this actor's queued offline edits.
      // Absolute session expiry and the existing inactivity monitor remain in force.
      consecutiveFailures += 1;
      const backoffMs = Math.min(
        ERROR_BACKOFF_INITIAL_MS * 2 ** (consecutiveFailures - 1),
        ERROR_BACKOFF_MAX_MS
      );
      nextRetryAfter = Date.now() + backoffMs;
      if (active && expiresAt && Date.now() >= expiresAt) await onRevoked();
    } finally {
      checking = false;
      if (active && pendingForceCheck) {
        pendingForceCheck = false;
        void check('online');
      }
    }
  };
  const timer = setInterval(() => void check('heartbeat'), HEARTBEAT_INTERVAL_MS);
  const checkOnReturn = () => {
    if (document.visibilityState === 'visible') void check('visibility');
  };
  const checkOnOnline = () => {
    consecutiveFailures = 0;
    nextRetryAfter = 0;
    if (document.visibilityState !== 'hidden') void check('online');
  };
  document.addEventListener('visibilitychange', checkOnReturn);
  window.addEventListener('online', checkOnOnline);
  void check('initial');
  return () => {
    active = false;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', checkOnReturn);
    window.removeEventListener('online', checkOnOnline);
  };
};
