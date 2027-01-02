// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOOTSTRAP_PLACEHOLDER_UID } from '@/constants/security';
import { defaultFirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { defaultFirestoreServiceRuntime } from '@/services/storage/firestore/firestoreServiceRuntime';
import {
  ClinicalLibraryVisibilityConflictError,
  buildLibraryVisibilityCacheKey,
  canReadClinicalLibraryVisibility,
  readCachedClinicalLibraryVisibility,
  resetClinicalLibraryVisibilityCacheRegistryForTests,
  saveClinicalLibraryVisibility,
  subscribeClinicalLibraryVisibility,
  writeCachedClinicalLibraryVisibility,
} from '@/features/clinical-library/services/libraryVisibilityService';
import {
  EMPTY_CLINICAL_LIBRARY_VISIBILITY,
  MalformedClinicalLibraryVisibilityError,
} from '@/features/clinical-library/domain/libraryVisibility';

const firestoreMocks = vi.hoisted(() => ({
  doc: vi.fn((_db: unknown, path: string) => ({ path })),
  onSnapshot: vi.fn(),
  runTransaction: vi.fn(),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
}));

vi.mock('firebase/firestore', () => firestoreMocks);

const ADMIN_ACTOR = {
  authorized: true,
  role: 'admin' as const,
  uid: 'admin-1',
};

const NURSE_ACTOR = {
  authorized: true,
  role: 'nurse_hospital' as const,
  uid: 'nurse-1',
};

describe('libraryVisibilityService', () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetClinicalLibraryVisibilityCacheRegistryForTests();
    vi.clearAllMocks();
    vi.spyOn(defaultFirestoreServiceRuntime, 'getDb').mockReturnValue({ __mockDb: true } as never);
    vi.spyOn(defaultFirebaseConfigRuntimeAdapter, 'getOptionalApp').mockReturnValue({
      options: { projectId: 'hhr-test-proj' },
    } as never);
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: true,
    });
  });

  afterEach(() => {
    window.localStorage.clear();
    resetClinicalLibraryVisibilityCacheRegistryForTests();
    vi.restoreAllMocks();
  });

  it('persists only revision and validated IDs (zero PHI) in localStorage cache', () => {
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({ hasValue: false });

    writeCachedClinicalLibraryVisibility('hanga_roa', {
      revision: 4,
      hiddenEntryIds: ['medif-latam', 'infusion'],
      hiddenScoreIds: ['cam-icu'],
    });

    const key = buildLibraryVisibilityCacheKey('hanga_roa', 'hhr-test-proj');
    expect(key).toBe('hhr:library-visibility:v1:hhr-test-proj:hanga_roa');
    const raw = JSON.parse(window.localStorage.getItem(key) ?? '{}');
    expect(raw).toEqual({
      schemaVersion: 1,
      revision: 4,
      hiddenEntryIds: ['medif-latam', 'infusion'],
      hiddenScoreIds: ['cam-icu'],
    });
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({
      hasValue: true,
      snapshot: {
        revision: 4,
        hiddenEntryIds: ['medif-latam', 'infusion'],
        hiddenScoreIds: ['cam-icu'],
      },
    });
  });

  it('treats corrupt cache payloads safely as a cache miss without throwing', () => {
    const key = buildLibraryVisibilityCacheKey('hanga_roa', 'hhr-test-proj');
    window.localStorage.setItem(key, '{bad-json');
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({ hasValue: false });

    resetClinicalLibraryVisibilityCacheRegistryForTests();
    window.localStorage.setItem(
      key,
      JSON.stringify({ schemaVersion: 99, revision: 1, hiddenEntryIds: [], hiddenScoreIds: [] })
    );
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({ hasValue: false });
  });

  it('rejects unauthorized or placeholder actors before opening Firestore', () => {
    expect(canReadClinicalLibraryVisibility({ authorized: false, role: 'admin', uid: 'u1' })).toBe(
      false
    );
    expect(
      canReadClinicalLibraryVisibility({
        authorized: true,
        role: 'admin',
        uid: BOOTSTRAP_PLACEHOLDER_UID,
      })
    ).toBe(false);

    const onNext = vi.fn();
    const onError = vi.fn();
    subscribeClinicalLibraryVisibility(
      'hanga_roa',
      { authorized: false, role: undefined, uid: undefined },
      onNext,
      onError
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onNext).not.toHaveBeenCalled();
    expect(firestoreMocks.onSnapshot).not.toHaveBeenCalled();
  });

  it('updates localStorage cache ONLY on server-confirmed valid snapshots and preserves cache on errors or fromCache misses', async () => {
    const initialCached = {
      revision: 2,
      hiddenEntryIds: ['medif-latam'],
      hiddenScoreIds: ['sas'] as const,
    };
    writeCachedClinicalLibraryVisibility('hanga_roa', initialCached);

    let snapshotCallback: ((snap: unknown) => void) | undefined;
    let errorCallback: ((err: unknown) => void) | undefined;
    const unsubscribeSpy = vi.fn();
    firestoreMocks.onSnapshot.mockImplementation(
      (
        _ref: unknown,
        _opts: unknown,
        onSnap: (snap: unknown) => void,
        onErr: (e: unknown) => void
      ) => {
        snapshotCallback = onSnap;
        errorCallback = onErr;
        return unsubscribeSpy;
      }
    );

    const onNext = vi.fn();
    const onError = vi.fn();
    const unsub = subscribeClinicalLibraryVisibility('hanga_roa', NURSE_ACTOR, onNext, onError);

    await vi.waitFor(() => {
      expect(firestoreMocks.doc).toHaveBeenCalledWith(
        expect.anything(),
        'hospitals/hanga_roa/settings/clinicalLibraryVisibility'
      );
      expect(snapshotCallback).toBeDefined();
    });

    // 1. Offline fromCache miss must report error and MUST NOT wipe localStorage cache.
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    snapshotCallback!({
      exists: () => false,
      data: () => undefined,
      metadata: { fromCache: true, hasPendingWrites: false },
    });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({
      hasValue: true,
      snapshot: initialCached,
    });

    // 1b. Stale Firestore cache entry (older revision than localStorage confirmed cache) must be ignored.
    snapshotCallback!({
      exists: () => true,
      data: () => ({
        schemaVersion: 1,
        revision: 1,
        hiddenEntryIds: [],
        hiddenScoreIds: [],
      }),
      metadata: { fromCache: true, hasPendingWrites: false },
    });
    expect(onNext).not.toHaveBeenCalled();
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({
      hasValue: true,
      snapshot: initialCached,
    });

    // 2. Malformed remote document triggers MalformedClinicalLibraryVisibilityError and preserves cache.
    snapshotCallback!({
      exists: () => true,
      data: () => ({ schemaVersion: 9, revision: 3, hiddenEntryIds: [], hiddenScoreIds: [] }),
      metadata: { fromCache: false, hasPendingWrites: false },
    });
    expect(onError).toHaveBeenLastCalledWith(expect.any(MalformedClinicalLibraryVisibilityError));
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({
      hasValue: true,
      snapshot: initialCached,
    });

    // 3. Firestore listener error preserves cache.
    errorCallback!(new Error('network-down'));
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({
      hasValue: true,
      snapshot: initialCached,
    });

    // 4. Server-confirmed valid snapshot updates cache and notifies subscriber.
    snapshotCallback!({
      exists: () => true,
      data: () => ({
        schemaVersion: 1,
        revision: 3,
        hiddenEntryIds: ['infusion'],
        hiddenScoreIds: ['wells-pe'],
      }),
      metadata: { fromCache: false, hasPendingWrites: false },
    });
    expect(onNext).toHaveBeenLastCalledWith(
      { revision: 3, hiddenEntryIds: ['infusion'], hiddenScoreIds: ['wells-pe'] },
      { fromCache: false }
    );
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({
      hasValue: true,
      snapshot: { revision: 3, hiddenEntryIds: ['infusion'], hiddenScoreIds: ['wells-pe'] },
    });

    // 5. Server-confirmed absent document caches revision 0.
    snapshotCallback!({
      exists: () => false,
      data: () => undefined,
      metadata: { fromCache: false, hasPendingWrites: false },
    });
    expect(onNext).toHaveBeenLastCalledWith(EMPTY_CLINICAL_LIBRARY_VISIBILITY, {
      fromCache: false,
    });
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({
      hasValue: true,
      snapshot: EMPTY_CLINICAL_LIBRARY_VISIBILITY,
    });

    unsub();
    expect(unsubscribeSpy).toHaveBeenCalledTimes(1);
  });

  it('saves via transaction with optimistic revision check and blocks non-admins or offline writes', async () => {
    await expect(
      saveClinicalLibraryVisibility(
        'hanga_roa',
        NURSE_ACTOR,
        { hiddenEntryIds: ['medif-latam'], hiddenScoreIds: [] },
        0
      )
    ).rejects.toThrow(/administradora/i);

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    await expect(
      saveClinicalLibraryVisibility(
        'hanga_roa',
        ADMIN_ACTOR,
        { hiddenEntryIds: ['medif-latam'], hiddenScoreIds: [] },
        0
      )
    ).rejects.toThrow(/conexión/i);

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });

    // Revision conflict rejects with ClinicalLibraryVisibilityConflictError.
    firestoreMocks.runTransaction.mockImplementationOnce(
      async (_db: unknown, updater: (tx: unknown) => Promise<void>) => {
        await updater({
          get: vi.fn().mockResolvedValue({
            exists: () => true,
            data: () => ({
              schemaVersion: 1,
              revision: 4,
              hiddenEntryIds: [],
              hiddenScoreIds: [],
            }),
          }),
          set: vi.fn(),
        });
      }
    );
    await expect(
      saveClinicalLibraryVisibility(
        'hanga_roa',
        ADMIN_ACTOR,
        { hiddenEntryIds: ['medif-latam'], hiddenScoreIds: ['news2'] },
        3
      )
    ).rejects.toThrow(ClinicalLibraryVisibilityConflictError);

    // Matching expected revision writes revision + 1 and updates local cache.
    const setSpy = vi.fn();
    firestoreMocks.runTransaction.mockImplementationOnce(
      async (_db: unknown, updater: (tx: unknown) => Promise<void>) => {
        await updater({
          get: vi.fn().mockResolvedValue({
            exists: () => true,
            data: () => ({
              schemaVersion: 1,
              revision: 4,
              hiddenEntryIds: [],
              hiddenScoreIds: [],
            }),
          }),
          set: setSpy,
        });
      }
    );

    const saved = await saveClinicalLibraryVisibility(
      'hanga_roa',
      ADMIN_ACTOR,
      { hiddenEntryIds: ['infusion', 'medif-latam'], hiddenScoreIds: ['qsofa'] },
      4
    );
    expect(saved).toEqual({
      revision: 5,
      hiddenEntryIds: ['medif-latam', 'infusion'],
      hiddenScoreIds: ['qsofa'],
    });
    expect(setSpy).toHaveBeenCalledWith(
      { path: 'hospitals/hanga_roa/settings/clinicalLibraryVisibility' },
      {
        schemaVersion: 1,
        revision: 5,
        hiddenEntryIds: ['medif-latam', 'infusion'],
        hiddenScoreIds: ['qsofa'],
        updatedByUid: 'admin-1',
        updatedAt: { __serverTimestamp: true },
      }
    );
    expect(readCachedClinicalLibraryVisibility('hanga_roa')).toEqual({
      hasValue: true,
      snapshot: saved,
    });
  });

  it('supports synthetic localhost multi-tab sync when local-only E2E mode is forced', async () => {
    window.localStorage.setItem('hhr_e2e_force_local_only_sync', 'true');
    const received: unknown[] = [];
    const onError = vi.fn();
    const unsub = subscribeClinicalLibraryVisibility(
      'hanga_roa',
      NURSE_ACTOR,
      snap => received.push(snap),
      onError
    );

    expect(received).toEqual([EMPTY_CLINICAL_LIBRARY_VISIBILITY]);
    const saved = await saveClinicalLibraryVisibility(
      'hanga_roa',
      ADMIN_ACTOR,
      { hiddenEntryIds: ['medif-latam'], hiddenScoreIds: ['cam-icu'] },
      0
    );
    expect(saved.revision).toBe(1);
    expect(received.at(-1)).toEqual(saved);
    expect(onError).not.toHaveBeenCalled();

    // Concurrent revision mismatch fails cleanly in synthetic store too.
    await expect(
      saveClinicalLibraryVisibility(
        'hanga_roa',
        ADMIN_ACTOR,
        { hiddenEntryIds: [], hiddenScoreIds: [] },
        0
      )
    ).rejects.toThrow(ClinicalLibraryVisibilityConflictError);

    unsub();
  });
});
