// @vitest-environment jsdom
import { getE2EBootstrapUser } from '@/hooks/useAuthStateSessionSupport';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import {
  extractForcedMovementAuthorityPatch,
  hasLocalRecordOverride,
  isForcedMovementAuthorityPatch,
  isRemoteTableConfigDisabled,
  readLocalRecordOverride,
} from '@/shared/runtime/localRuntimeOverrides';
import { localPersistence } from '@/services/storage/localpersistence/localPersistenceService';
import {
  getStorageFallbackNotice,
  shouldShowStorageFallbackUi,
} from '@/services/storage/storageFallbackUiPolicy';
import {
  startBrowserSyncWakeup,
  SYNC_QUEUE_WAKE_INTERVAL_MS,
} from '@/services/storage/sync/browserSyncRuntime';
import {
  buildSyncMutationIdentity,
  resetSyncMutationIdentityForTests,
} from '@/services/storage/sync/syncMutationIdentity';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('browserSyncWakeup', () => {
  let stop: (() => void) | undefined;
  afterEach(() => {
    stop?.();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it('wakes a persisted or delayed retry without requiring another edit or online transition', async () => {
    vi.useFakeTimers();
    const wake = vi.fn();
    stop = startBrowserSyncWakeup(wake, () => true);
    await vi.advanceTimersByTimeAsync(0);
    expect(wake).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SYNC_QUEUE_WAKE_INTERVAL_MS);
    expect(wake).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(SYNC_QUEUE_WAKE_INTERVAL_MS);
    expect(wake).toHaveBeenCalledTimes(3);
  });
  it('reevaluates connection/session on every wake and stops all callbacks on disposal', async () => {
    vi.useFakeTimers();
    let eligible = false;
    const wake = vi.fn();
    stop = startBrowserSyncWakeup(wake, () => eligible);
    await vi.advanceTimersByTimeAsync(SYNC_QUEUE_WAKE_INTERVAL_MS);
    window.dispatchEvent(new Event('online'));
    expect(wake).not.toHaveBeenCalled();
    eligible = true;
    window.dispatchEvent(new Event('focus'));
    expect(wake).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SYNC_QUEUE_WAKE_INTERVAL_MS);
    expect(wake).toHaveBeenCalledTimes(2);
    eligible = false;
    await vi.advanceTimersByTimeAsync(SYNC_QUEUE_WAKE_INTERVAL_MS);
    expect(wake).toHaveBeenCalledTimes(2);
    stop();
    eligible = true;
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(SYNC_QUEUE_WAKE_INTERVAL_MS);
    expect(wake).toHaveBeenCalledTimes(2);
  });

  it('skips periodic timer wakes while the tab is hidden and wakes when returning visible', async () => {
    vi.useFakeTimers();
    const wake = vi.fn();
    let visibilityState: DocumentVisibilityState = 'hidden';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibilityState);

    stop = startBrowserSyncWakeup(wake, () => true);
    await vi.advanceTimersByTimeAsync(0);
    expect(wake).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(SYNC_QUEUE_WAKE_INTERVAL_MS * 3);
    expect(wake).toHaveBeenCalledTimes(1);

    visibilityState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(wake).toHaveBeenCalledTimes(2);
  });
});

describe('localPersistenceService', () => {
  const makeRecord = (date: string): DailyRecord => ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: `${date}T00:00:00.000Z`,
    nurses: [],
    activeExtraBeds: [],
  });

  describe('localPersistenceService', () => {
    beforeEach(() => {
      localStorage.clear();
    });

    describe('records', () => {
      it('saves and retrieves record maps', () => {
        localPersistence.records.save(makeRecord('2026-02-18'));
        localPersistence.records.save(makeRecord('2026-02-19'));

        const all = localPersistence.records.getAll();
        expect(Object.keys(all)).toHaveLength(2);
        expect(localPersistence.records.getForDate('2026-02-18')?.date).toBe('2026-02-18');
      });

      it('filters by month and resolves previous date', () => {
        localPersistence.records.save(makeRecord('2026-01-01'));
        localPersistence.records.save(makeRecord('2026-01-03'));
        localPersistence.records.save(makeRecord('2026-02-01'));

        expect(localPersistence.records.getRecordsForMonth(2026, 1)).toHaveLength(2);
        expect(localPersistence.records.getPreviousDayRecord('2026-01-10')?.date).toBe(
          '2026-01-03'
        );
      });
    });

    describe('settings', () => {
      it('persists and reads setting values', () => {
        localPersistence.settings.save('feature_x', { enabled: true });
        const value = localPersistence.settings.get('feature_x', { enabled: false });
        expect(value).toEqual({ enabled: true });
      });

      it('clears tracked settings only', () => {
        localStorage.setItem('untracked_key', 'keep');
        localPersistence.settings.save('tracked_a', 1);
        localPersistence.settings.save('tracked_b', 2);

        localPersistence.settings.clearAll();

        expect(localStorage.getItem('tracked_a')).toBeNull();
        expect(localStorage.getItem('tracked_b')).toBeNull();
        expect(localStorage.getItem('untracked_key')).toBe('keep');
      });
    });
  });
});

describe('sessionGenerationBridge', () => {
  afterEach(() => {
    setSessionGeneration(null);
    vi.restoreAllMocks();
  });

  it('silently notifies the existing page bridge on admission, replacement and logout only', () => {
    const post = vi.spyOn(window, 'postMessage');
    setSessionGeneration('synthetic-a');
    setSessionGeneration('synthetic-a');
    setSessionGeneration('synthetic-b');
    setSessionGeneration(null);
    expect(post.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [
        { type: 'HHR_RAYEN_SESSION_CHANGED' },
        window.location.origin,
      ])
    );
  });
});

describe('storageBrowserRuntimeContracts', () => {
  describe('firestore E2E authority routing', () => {
    beforeEach(() => localStorage.clear());

    it('routes only movement patches when the authority callable is forced', () => {
      const movementPatch = {
        discharges: [{ id: 'd-1', clinicalEpisodeId: '910001' }],
        transfers: [],
        cma: [],
        dateTimestamp: 1773360000000,
      };

      expect(isForcedMovementAuthorityPatch(movementPatch)).toBe(false);

      localStorage.setItem('hhr_e2e_force_authority_callable', 'true');
      expect(isForcedMovementAuthorityPatch(movementPatch)).toBe(true);
      expect(isForcedMovementAuthorityPatch({ ...movementPatch, handoff: 'mixed' })).toBe(false);
      expect(extractForcedMovementAuthorityPatch(movementPatch)).toEqual({
        discharges: movementPatch.discharges,
        transfers: [],
        cma: [],
      });
    });
  });

  describe('syncMutationIdentity optional storage', () => {
    beforeEach(() => resetSyncMutationIdentityForTests());
    afterEach(() => vi.restoreAllMocks());

    it.each(['localStorage', 'sessionStorage'] as const)(
      'keeps stable runtime identity and unique mutations when %s access throws',
      capability => {
        vi.spyOn(globalThis, capability, 'get').mockImplementation(() => {
          throw new DOMException('Access denied', 'SecurityError');
        });
        const first = buildSyncMutationIdentity();
        const second = buildSyncMutationIdentity();
        expect(first.clientId).toMatch(/^client_/);
        expect(first.tabId).toMatch(/^tab_/);
        expect(second.clientId).toBe(first.clientId);
        expect(second.tabId).toBe(first.tabId);
        expect(second.mutationId).not.toBe(first.mutationId);
      }
    );
  });
});

describe('storageFallbackUiPolicy', () => {
  describe('storageFallbackUiPolicy', () => {
    beforeEach(() => {
      window.sessionStorage.clear();
    });

    it('shows fallback UI directly when fallback mode is active', () => {
      expect(shouldShowStorageFallbackUi(true)).toBe(true);
      expect(shouldShowStorageFallbackUi(false)).toBe(false);
    });

    it('exposes a degraded operational notice for fallback mode', () => {
      expect(getStorageFallbackNotice()).toMatchObject({
        channel: 'warning',
        state: 'degraded',
        actionRequired: false,
        title: 'Guardado local limitado',
      });
    });
  });
});

describe('E2E runtime hooks disabled on non-local hosts', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete window.__HHR_E2E_OVERRIDE__;
    localStorage.removeItem('hhr_e2e_bootstrap_user');
  });

  it('ignores injected __HHR_E2E_OVERRIDE__ and bootstrap user outside E2E/localhost', () => {
    vi.stubEnv('VITE_E2E_MODE', 'false');
    vi.stubGlobal('location', { ...window.location, hostname: 'hhr-hospitalizados.app' });
    window.__HHR_E2E_OVERRIDE__ = {
      '2026-04-04': { date: '2026-04-04' } as DailyRecord,
    };
    localStorage.setItem(
      'hhr_e2e_bootstrap_user',
      JSON.stringify({ uid: 'forged', email: 'forged@example.com', role: 'admin' })
    );

    expect(getE2EBootstrapUser()).toBeNull();
    expect(hasLocalRecordOverride()).toBe(false);
    expect(readLocalRecordOverride('2026-04-04')).toBeNull();
    expect(isRemoteTableConfigDisabled()).toBe(false);
  });
});
