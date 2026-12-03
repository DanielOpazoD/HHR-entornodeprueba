// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import {
  reconcileAuthorizedSessionOwner,
  tryReconcileSameSessionOwnerSync,
} from '@/services/session/sessionScopedStorageService';
import { SESSION_CLEANUP_PENDING_KEY, SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import {
  getSessionGeneration,
  getSessionOwner,
  runSessionStorageTransition,
  SESSION_GENERATION_KEY,
  setSessionGeneration,
} from '@/services/session/sessionStorageTransition';

describe('tryReconcileSameSessionOwnerSync', () => {
  beforeEach(() => {
    localStorage.clear();
    setSessionGeneration(null);
  });

  it('synchronously reconciles a same-owner refresh when storage is clean and has a generation', async () => {
    await reconcileAuthorizedSessionOwner('user:same-1', 'nurse_hospital');
    const generation = localStorage.getItem(SESSION_GENERATION_KEY);
    expect(generation).toBeTruthy();

    // Simulate a fresh page reload where in-memory generation is cleared but localStorage persists.
    setSessionGeneration(null);
    expect(getSessionOwner()).toBeNull();

    expect(tryReconcileSameSessionOwnerSync('user:same-1', 'nurse_hospital')).toBe(true);
    expect(getSessionOwner()).toBe('user:same-1');
    expect(getSessionGeneration()).toBe(generation);
  });

  it('falls back to async reconciliation when owner differs, cleanup is pending, or generation is missing', () => {
    localStorage.setItem(SESSION_OWNER_KEY, 'user:previous');
    localStorage.setItem(SESSION_GENERATION_KEY, 'gen-1');
    expect(tryReconcileSameSessionOwnerSync('user:other', 'doctor_urgency')).toBe(false);

    localStorage.setItem(SESSION_OWNER_KEY, 'user:same-1');
    localStorage.setItem(SESSION_CLEANUP_PENDING_KEY, '1');
    expect(tryReconcileSameSessionOwnerSync('user:same-1', 'nurse_hospital')).toBe(false);

    localStorage.removeItem(SESSION_CLEANUP_PENDING_KEY);
    localStorage.removeItem(SESSION_GENERATION_KEY);
    expect(tryReconcileSameSessionOwnerSync('user:same-1', 'nurse_hospital')).toBe(false);
  });

  it('falls back to async reconciliation while another storage transition is active', async () => {
    localStorage.setItem(SESSION_OWNER_KEY, 'user:same-1');
    localStorage.setItem(SESSION_GENERATION_KEY, 'gen-active');

    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const inFlight = runSessionStorageTransition(() => gate);

    expect(tryReconcileSameSessionOwnerSync('user:same-1', 'nurse_hospital')).toBe(false);

    release();
    await inFlight;

    expect(tryReconcileSameSessionOwnerSync('user:same-1', 'nurse_hospital')).toBe(true);
  });
});
