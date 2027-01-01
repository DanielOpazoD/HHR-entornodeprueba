import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearSessionDailyRecords } from '@/services/session/sessionSyncQueuePreservation';
import {
  clearSessionScopedClientState,
  getStoredSessionOwnerKey,
  reconcileAuthorizedSessionOwner,
} from '@/services/session/sessionScopedStorageService';
import {
  getSessionGeneration,
  setSessionGeneration,
} from '@/services/session/sessionStorageTransition';
import { AUDIT_CONNECTION_OUTBOX_PREFIX } from '@/services/admin/auditSession/auditConnectionOutbox';
import { cudyrReportCache } from '@/features/cudyr/services/cudyrReportCache';
import {
  dicomImageInfo,
  registerDicomImage,
} from '@/features/radiology/services/dicomImageRegistry';
import { ClinicalDocumentRepository } from '@/services/repositories/ClinicalDocumentRepository';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { logger } from '@/services/utils/loggerService';

vi.mock('@/services/session/sessionSyncQueuePreservation', () => ({
  clearSessionDailyRecords: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/services/observability/operationalTelemetryRecorder', () => ({
  recordOperationalTelemetry: vi.fn(),
}));

const createSignal = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(complete => {
    resolve = complete;
  });
  return { promise, resolve };
};

const defaultLocalStorage = globalThis.localStorage;
const defaultSessionStorage = globalThis.sessionStorage;
const defaultNavigator = globalThis.navigator;

describe('session cleanup isolation', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', defaultLocalStorage);
    vi.stubGlobal('sessionStorage', defaultSessionStorage);
    vi.stubGlobal('navigator', defaultNavigator);
    await clearSessionScopedClientState('manual');
  });
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    setSessionGeneration(null);
  });

  it('does not admit a new owner while the previous cleanup is pending', async () => {
    localStorage.setItem('hhr_session_owner_v1', 'user:old');
    const cleanupStarted = createSignal();
    let finishCleanup!: () => void;
    vi.mocked(clearSessionDailyRecords).mockImplementationOnce(
      () =>
        new Promise<void>(resolve => {
          finishCleanup = resolve;
          cleanupStarted.resolve();
        })
    );
    const cleanup = clearSessionScopedClientState('manual');
    let admitted = false;
    const admission = reconcileAuthorizedSessionOwner('user:new').then(() => {
      admitted = true;
      localStorage.setItem('hhr_new_session_data', 'keep');
    });
    // Observe the held cleanup before checking admission.
    await cleanupStarted.promise;
    const admittedBeforeCleanup = admitted;
    finishCleanup();
    await Promise.all([cleanup, admission]);
    expect(admittedBeforeCleanup).toBe(false);
    expect(getStoredSessionOwnerKey()).toBe('user:new');
    expect(localStorage.getItem('hhr_new_session_data')).toBe('keep');
  });

  it('attempts the remaining cleanup when the record store rejects', async () => {
    localStorage.setItem('hhr_session_owner_v1', 'user:old');
    localStorage.setItem('hhr_private', 'old');
    sessionStorage.setItem('hhr_private', 'old');
    vi.mocked(clearSessionDailyRecords).mockRejectedValueOnce(new Error('store unavailable'));
    await clearSessionScopedClientState('manual').catch(() => undefined);
    expect(clearSessionDailyRecords).toHaveBeenCalledWith('user:old');
    expect(localStorage.getItem('hhr_private')).toBeNull();
    expect(sessionStorage.getItem('hhr_private')).toBeNull();
  });

  it('keeps undelivered audit connection events and pendingEnd records while clearing finished connections and user keys', async () => {
    localStorage.setItem('hhr_session_owner_v1', 'user:old');
    const queuedKey = `${AUDIT_CONNECTION_OUTBOX_PREFIX}conn_c1_end`;
    localStorage.setItem(queuedKey, '{"entry":{}}');
    localStorage.setItem(
      'hhr_audit_connection_v1',
      JSON.stringify({ id: 'c1', uid: 'u1', email: 'u1@h.cl', endedAt: 100, pendingEnd: 'manual' })
    );
    localStorage.setItem('hhr_private', 'old');
    localStorage.setItem('hhr-hyphen-private', 'old');
    localStorage.setItem('censusEmailActiveRecipientListId', 'list-1');
    await clearSessionScopedClientState('manual');
    expect(localStorage.getItem(queuedKey)).not.toBeNull();
    expect(localStorage.getItem('hhr_audit_connection_v1')).not.toBeNull();
    expect(localStorage.getItem('hhr_private')).toBeNull();
    expect(localStorage.getItem('hhr-hyphen-private')).toBeNull();
    expect(localStorage.getItem('censusEmailActiveRecipientListId')).toBeNull();

    // Without pendingEnd (normal ended connection), hhr_audit_connection_v1 is cleared on logout.
    await reconcileAuthorizedSessionOwner('user:old');
    localStorage.setItem(
      'hhr_audit_connection_v1',
      JSON.stringify({ id: 'c2', uid: 'u1', email: 'u1@h.cl', endedAt: 200 })
    );
    await clearSessionScopedClientState('manual');
    expect(localStorage.getItem('hhr_audit_connection_v1')).toBeNull();
  });

  it('still attempts Firebase logout when Web Storage is blocked', async () => {
    const signOut = vi.fn().mockResolvedValue(undefined);
    sessionStorage.setItem('hhr_private', 'old');
    vi.stubGlobal('localStorage', {
      ...defaultLocalStorage,
      getItem: vi.fn(() => {
        throw new Error('blocked');
      }),
    });
    await expect(clearSessionScopedClientState('manual', signOut)).rejects.toThrow('blocked');
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(clearSessionDailyRecords).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    expect(sessionStorage.getItem('hhr_private')).toBeNull();
  });

  it('attempts every backend when writing the cleanup marker fails', async () => {
    await reconcileAuthorizedSessionOwner('user:old');
    sessionStorage.setItem('hhr_private', 'old');
    const write = defaultLocalStorage.setItem.bind(defaultLocalStorage);
    vi.stubGlobal('localStorage', {
      ...defaultLocalStorage,
      setItem: vi.fn((key, value) => {
        if (key === 'hhr_session_cleanup_pending_v1') throw new Error('quota');
        write(key, value);
      }),
    });
    const signOut = vi.fn().mockResolvedValue(undefined);
    await expect(clearSessionScopedClientState('manual', signOut)).rejects.toThrow('quota');
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(clearSessionDailyRecords).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem('hhr_private')).toBeNull();
  });

  it('reports a failed local closure without deleting another document’s generation', async () => {
    await reconcileAuthorizedSessionOwner('user:old');
    localStorage.setItem('hhr_session_generation_v1', 'replacement');
    localStorage.setItem('hhr_new_session_data', 'keep');
    const signOut = vi.fn().mockRejectedValue(new Error('auth unavailable'));
    await expect(clearSessionScopedClientState('manual', signOut)).rejects.toThrow();
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(clearSessionDailyRecords).not.toHaveBeenCalled();
    expect(localStorage.getItem('hhr_new_session_data')).toBe('keep');
  });

  it('does not claim a shared generation before this document has admitted its owner', async () => {
    localStorage.setItem('hhr_session_owner_v1', 'user:replacement');
    localStorage.setItem('hhr_session_generation_v1', 'replacement');
    localStorage.setItem('hhr_new_session_data', 'keep');
    sessionStorage.setItem('hhr_private', 'old');
    const signOut = vi.fn().mockResolvedValue(undefined);
    await clearSessionScopedClientState('manual', signOut);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(clearSessionDailyRecords).not.toHaveBeenCalled();
    expect(getStoredSessionOwnerKey()).toBe('user:replacement');
    expect(localStorage.getItem('hhr_new_session_data')).toBe('keep');
    expect(sessionStorage.getItem('hhr_private')).toBeNull();
  });

  it('retries failed local auth closure without admitting its stale authorized event', async () => {
    await reconcileAuthorizedSessionOwner('user:old');
    const signOut = vi
      .fn()
      .mockRejectedValueOnce(new Error('auth unavailable'))
      .mockResolvedValue(undefined);
    await expect(clearSessionScopedClientState('manual', signOut)).rejects.toThrow();
    await expect(reconcileAuthorizedSessionOwner('user:old')).rejects.toThrow('authenticate again');
    expect(signOut).toHaveBeenCalledTimes(2);
    await reconcileAuthorizedSessionOwner('user:new');
    expect(getStoredSessionOwnerKey()).toBe('user:new');
  });

  it('serializes two independent document runtimes through the shared browser lock', async () => {
    let lockTail: Promise<unknown> = Promise.resolve();
    const request = vi.fn((_name: string, callback: () => Promise<unknown>) => {
      const result = lockTail.then(callback);
      lockTail = result.catch(() => undefined);
      return result;
    });
    vi.stubGlobal('navigator', { locks: { request } });
    vi.resetModules();
    const tabA = await import('@/services/session/sessionScopedStorageService');
    vi.resetModules();
    const tabB = await import('@/services/session/sessionScopedStorageService');
    await tabA.reconcileAuthorizedSessionOwner('user:old');
    const closureStarted = createSignal();
    let finish!: () => void;
    const closing = tabA.clearSessionScopedClientState(
      'manual',
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
          closureStarted.resolve();
        })
    );
    let admitted = false;
    const opening = tabB.reconcileAuthorizedSessionOwner('user:new').then(() => {
      admitted = true;
    });
    await closureStarted.promise;
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(admitted).toBe(false);
    finish();
    await Promise.all([closing, opening]);
    expect(getStoredSessionOwnerKey()).toBe('user:new');
    expect(request).toHaveBeenCalledWith('hhr-session-storage-transition', expect.any(Function));
  });

  it('does not publish an owner after failed cleanup and retries before admission', async () => {
    await reconcileAuthorizedSessionOwner('user:old');
    vi.mocked(clearSessionDailyRecords).mockRejectedValueOnce(new Error('store unavailable'));
    await expect(clearSessionScopedClientState('manual')).rejects.toThrow();
    expect(getStoredSessionOwnerKey()).toBe('user:old');
    // A replacement login persists Firebase before storage admission. Retrying
    // HHR cleanup must leave that new credential entry intact.
    const firebaseEntry = JSON.stringify({ uid: 'new' });
    sessionStorage.setItem('firebase:authUser:synthetic', firebaseEntry);
    sessionStorage.setItem('hhr_previous_session_data', 'remove');
    await reconcileAuthorizedSessionOwner('user:new');
    expect(clearSessionDailyRecords).toHaveBeenCalledTimes(2);
    expect(getStoredSessionOwnerKey()).toBe('user:new');
    expect(sessionStorage.getItem('firebase:authUser:synthetic')).toBe(firebaseEntry);
    expect(sessionStorage.getItem('hhr_previous_session_data')).toBeNull();
  });

  it('clears shared records once for two queued closures of the same generation', async () => {
    await reconcileAuthorizedSessionOwner('user:old');
    await Promise.all([
      clearSessionScopedClientState('manual'),
      clearSessionScopedClientState('manual'),
    ]);
    expect(clearSessionDailyRecords).toHaveBeenCalledTimes(1);
  });

  it('ignores a queued old closure after the same user starts a new generation', async () => {
    await reconcileAuthorizedSessionOwner('user:same');
    const oldGeneration = getSessionGeneration();
    await clearSessionScopedClientState('manual');
    await reconcileAuthorizedSessionOwner('user:same');
    expect(getSessionGeneration()).not.toBe(oldGeneration);
    const signOut = vi.fn();
    localStorage.setItem('hhr_new_session_data', 'keep');
    await clearSessionScopedClientState('manual', signOut, oldGeneration);
    expect(signOut).not.toHaveBeenCalled();
    expect(clearSessionDailyRecords).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('hhr_new_session_data')).toBe('keep');
  });

  it('waits for local Firebase closure as well as storage before admitting a user', async () => {
    await reconcileAuthorizedSessionOwner('user:old');
    const closureStarted = createSignal();
    let finish!: () => void;
    const closing = clearSessionScopedClientState(
      'manual',
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
          closureStarted.resolve();
        })
    );
    const admission = reconcileAuthorizedSessionOwner('user:new');
    await closureStarted.promise;
    expect(getStoredSessionOwnerKey()).toBe('user:old');
    finish();
    await Promise.all([closing, admission]);
    expect(getStoredSessionOwnerKey()).toBe('user:new');
  });

  it('clears hhr. and hhr: keys in Web Storage and purges in-memory caches on session change', async () => {
    await reconcileAuthorizedSessionOwner('user:old');
    localStorage.setItem('hhr.tableConfig.lastKnown', '{"compact":true}');
    localStorage.setItem('hhr:diagnosis-catalog:v1', '{"items":[]}');
    sessionStorage.setItem('hhr.sessionPermissionRecoveryReloadAt', '12345');
    sessionStorage.setItem('hhr:temp-session-note', 'secret');

    const cacheOwner = {};
    const cudyrCache = cudyrReportCache(cacheOwner, 'scope:old', true);
    cudyrCache.put({
      schemaVersion: 1,
      from: '2026-03-01',
      to: '2026-03-01',
      generatedAt: '2026-03-01T10:00:00.000Z',
      rows: [],
      coverage: [],
      captures: [],
      observations: [],
      issues: [],
      corrections: [],
      dischargeAudit: [],
    } as never);
    expect(cudyrCache.get('2026-03-01', '2026-03-01')).toBeDefined();

    registerDicomImage('dicom:img-1', {
      seriesUid: 's1',
      seriesNumber: 1,
      index: 0,
      instanceUid: 'i1',
      modality: 'CT',
      huCalibrated: true,
      color: false,
      spacing: {},
    });
    expect(dicomImageInfo('dicom:img-1')).toBeDefined();

    setFirestoreEnabled(false);
    try {
      localStorage.setItem(
        'hhr_clinical_documents_local_v1',
        JSON.stringify({ hanga_roa: { 'doc-1': { id: 'doc-1', episodeKey: 'ep-1' } } })
      );
      await ClinicalDocumentRepository.get('doc-1', 'hanga_roa').catch(() => null);
    } finally {
      setFirestoreEnabled(true);
    }

    logger.warn('session-test', 'entry that must not survive logout');
    expect(logger.getEntries().length).toBeGreaterThan(0);

    await clearSessionScopedClientState('manual');

    expect(localStorage.getItem('hhr.tableConfig.lastKnown')).toBeNull();
    expect(localStorage.getItem('hhr:diagnosis-catalog:v1')).toBeNull();
    expect(sessionStorage.getItem('hhr.sessionPermissionRecoveryReloadAt')).toBeNull();
    expect(sessionStorage.getItem('hhr:temp-session-note')).toBeNull();
    expect(
      cudyrReportCache(cacheOwner, 'scope:old', true).get('2026-03-01', '2026-03-01')
    ).toBeUndefined();
    expect(dicomImageInfo('dicom:img-1')).toBeUndefined();
    expect(logger.getEntries()).toEqual([]);
  });
});
