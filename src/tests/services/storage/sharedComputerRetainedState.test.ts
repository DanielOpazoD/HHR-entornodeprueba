// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requeueQuarantinedTask } from '@/services/storage/sync/dexieSyncQueueQuarantine';
import * as indexedDbCore from '@/services/storage/indexeddb/indexedDbCore';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import {
  clearErrorLogs,
  getErrorLogs,
  saveErrorLog,
} from '@/services/storage/indexeddb/indexedDbErrorLogService';
import {
  clearSessionScopedClientState,
  reconcileAuthorizedSessionOwner,
} from '@/services/session/sessionScopedStorageService';
import {
  purgeExpiredRetainedSyncQueueTasks,
  RETAINED_SYNC_QUEUE_TTL_MS,
} from '@/services/session/sessionSyncQueuePreservation';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import {
  appendOperationalTelemetryEvent,
  persistOperationalTelemetryEvents,
  readOperationalTelemetryEvents,
} from '@/services/observability/operationalTelemetryStore';
import * as operationalTelemetryRecorderModule from '@/services/observability/operationalTelemetryRecorder';

const ownerA = 'user:hhrn_synthetic-a';
const ownerB = 'user:hhrn_synthetic-b';
const day = { date: '2026-11-01', beds: { R1: { patientName: 'SYNTHETIC PATIENT A' } } };

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  persistOperationalTelemetryEvents([]);
  await hospitalDB.errorLogs.clear();
  await hospitalDB.syncQueue.clear();
  await reconcileAuthorizedSessionOwner(ownerA);
});
afterEach(async () => {
  vi.useRealTimers();
  await hospitalDB.errorLogs.clear();
  await hospitalDB.syncQueue.clear();
  localStorage.clear();
  sessionStorage.clear();
  setSessionGeneration(null);
  persistOperationalTelemetryEvents([]);
});

describe('shared Chrome profile: zero residual PHI after logout and 72h queue TTL', () => {
  it('clears errorLogs, operationalTelemetryEvents and retired handoff drafts on logout', async () => {
    const event = {
      category: 'sync' as const,
      status: 'failed' as const,
      operation: 'firestore_write' as const,
      timestamp: new Date().toISOString(),
      context: { patientName: 'SYNTHETIC PATIENT A', actor: ownerA },
    };
    persistOperationalTelemetryEvents([event]);
    await saveErrorLog({
      id: 'synthetic-error-a',
      timestamp: event.timestamp,
      severity: 'medium',
      message: 'Synthetic unsent clinical operation',
      userId: ownerA,
      context: event.context,
    });
    const draftSlot = `hhr.medicalHandoffDraft.v2:${ownerA}:synthetic-writer:synthetic-key`;
    localStorage.setItem(
      draftSlot,
      JSON.stringify({ date: day.date, value: 'SYNTHETIC PATIENT A HANDOFF' })
    );
    localStorage.setItem('hhr_private_probe', 'SYNTHETIC PATIENT A PRIVATE');
    await hospitalDB.settings.put({ id: 'censusEmailRecipients', value: ['staff@hhr.invalid'] });
    await hospitalDB.settings.put({ id: 'censusEmailActiveRecipientListId', value: 'list-a' });

    const telemetrySpy = vi.spyOn(operationalTelemetryRecorderModule, 'recordOperationalTelemetry');
    await clearSessionScopedClientState('manual');
    // Logout must never write ownerKey/telemetry back into localStorage after clearing.
    expect(telemetrySpy).not.toHaveBeenCalled();
    expect(localStorage.getItem('operationalTelemetryEvents')).toBeNull();
    telemetrySpy.mockRestore();
    expect(await hospitalDB.settings.get('censusEmailRecipients')).toBeUndefined();
    expect(await hospitalDB.settings.get('censusEmailActiveRecipientListId')).toBeUndefined();

    await reconcileAuthorizedSessionOwner(ownerB);

    expect(localStorage.getItem('hhr_private_probe')).toBeNull();
    expect(localStorage.getItem(draftSlot)).toBeNull();
    expect(localStorage.getItem('operationalTelemetryEvents')).toBeNull();
    expect(await hospitalDB.errorLogs.count()).toBe(0);
    expect({ telemetry: readOperationalTelemetryEvents(), errors: await getErrorLogs() }).toEqual({
      telemetry: [],
      errors: [],
    });
    expect(JSON.stringify(localStorage)).not.toContain('SYNTHETIC PATIENT A');
  });

  it("clears only what the person can see during an active session: own history, or the team's for an admin", async () => {
    const log = (id: string, localOwnerKey: string) => ({
      id,
      timestamp: new Date().toISOString(),
      severity: 'medium' as const,
      message: id,
      localOwnerKey,
    });
    await hospitalDB.errorLogs.add(log('owned-a', ownerA));
    await hospitalDB.errorLogs.add(log('owned-b', ownerB));
    setSessionGeneration('gen-b', ownerB);

    await clearErrorLogs();
    expect((await hospitalDB.errorLogs.toArray()).map(entry => entry.id)).toEqual(['owned-a']);

    await saveErrorLog({
      id: 'owned-b-again',
      timestamp: new Date().toISOString(),
      severity: 'medium',
      message: 'owned-b-again',
    });
    await clearErrorLogs('admin');
    expect(await hospitalDB.errorLogs.count()).toBe(0);
  });

  it('isolates telemetry readers by active session owner', () => {
    const event = {
      category: 'sync' as const,
      status: 'failed' as const,
      operation: 'firestore_write' as const,
      timestamp: new Date().toISOString(),
      context: { bedLabel: 'beds.R1' },
    };
    persistOperationalTelemetryEvents([event]);
    appendOperationalTelemetryEvent(event);
    expect(readOperationalTelemetryEvents()).toEqual([event]);

    setSessionGeneration('gen-b', ownerB);
    expect(readOperationalTelemetryEvents()).toEqual([]);
  });

  it('rejects an error history read overtaken by a session change', async () => {
    let release!: () => void;
    const waiting = new Promise<void>(resolve => {
      release = resolve;
    });
    const ready = vi.spyOn(indexedDbCore, 'ensureDbReady').mockReturnValueOnce(waiting);
    const read = getErrorLogs();
    const rejected = expect(read).rejects.toThrow('La sesión cambió');
    setSessionGeneration('synthetic-replacement');
    release();
    await rejected;
    ready.mockRestore();
  });

  it('purges only expired quarantined work when admitting a session', async () => {
    const retainedAt = Date.now() - RETAINED_SYNC_QUEUE_TTL_MS;
    for (const status of ['PENDING', 'PROCESSING', 'RETIRED', 'FAILED', 'CONFLICT'] as const) {
      await hospitalDB.syncQueue.add({
        opId: status,
        ownerKey: ownerA,
        type: 'UPDATE_DAILY_RECORD',
        key: `daily:${day.date}`,
        payload: day,
        timestamp: retainedAt,
        retryCount: 0,
        status,
        retainedAt,
      });
    }
    expect(await purgeExpiredRetainedSyncQueueTasks()).toBe(2);
    expect((await hospitalDB.syncQueue.toArray()).map(task => task.status)).toEqual([
      'PENDING',
      'PROCESSING',
      'RETIRED',
    ]);
  });

  it('retains unsent syncQueue across logout for < 72h and purges it after 73h', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date('2026-11-01T12:00:00.000Z').getTime();
    vi.setSystemTime(t0);

    await hospitalDB.syncQueue.add({
      opId: 'synthetic-unsent-edit',
      ownerKey: ownerA,
      type: 'UPDATE_DAILY_RECORD',
      key: `daily:${day.date}`,
      payload: day,
      timestamp: t0,
      retryCount: 0,
      status: 'PENDING',
      syncContract: { changedPaths: ['beds.R1.pathology'] },
    });

    await clearSessionScopedClientState('manual');
    await reconcileAuthorizedSessionOwner(ownerB);

    // Within 72h, unsent clinical work remains recoverable in syncQueue (0 outside syncQueue)
    const retained = await hospitalDB.syncQueue.toArray();
    expect(retained).toHaveLength(1);
    expect(retained[0].retainedAt).toBe(t0);
    expect(await hospitalDB.errorLogs.count()).toBe(0);
    expect(JSON.stringify(localStorage)).not.toContain('SYNTHETIC PATIENT A');

    // After 73h, next session admission purges expired retained syncQueue tasks completely
    vi.setSystemTime(t0 + RETAINED_SYNC_QUEUE_TTL_MS + 60 * 60 * 1000);
    await clearSessionScopedClientState('manual');
    await reconcileAuthorizedSessionOwner(ownerB);

    expect(await hospitalDB.syncQueue.toArray()).toEqual([]);
    expect(JSON.stringify(await hospitalDB.syncQueue.toArray())).not.toContain(
      'SYNTHETIC PATIENT A'
    );
  });

  it('never purges active-session CONFLICT/FAILED tasks > 72h whose projection is not released', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date('2026-11-01T12:00:00.000Z').getTime();
    vi.setSystemTime(t0);

    await hospitalDB.syncQueue.add({
      opId: 'synthetic-active-conflict',
      ownerKey: ownerA,
      type: 'UPDATE_DAILY_RECORD',
      key: `daily:${day.date}`,
      payload: day,
      timestamp: t0,
      retryCount: 1,
      status: 'CONFLICT',
      lastErrorCode: 'field_changed_elsewhere',
      lastErrorAt: t0,
      syncContract: { changedPaths: ['beds.R1.pathology'] },
    });

    // Advance 80 hours while session remains active (same owner, never logged out)
    vi.setSystemTime(t0 + RETAINED_SYNC_QUEUE_TTL_MS + 8 * 60 * 60 * 1000);
    await reconcileAuthorizedSessionOwner(ownerA);

    const remaining = await hospitalDB.syncQueue.toArray();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]).toMatchObject({
      opId: 'synthetic-active-conflict',
      status: 'CONFLICT',
    });
    const logout = Date.now();
    await clearSessionScopedClientState('manual');
    await reconcileAuthorizedSessionOwner(ownerB);
    expect(await hospitalDB.syncQueue.toArray()).toMatchObject([
      { status: 'CONFLICT', projectionReleased: true, retainedAt: logout },
    ]);
    vi.setSystemTime(logout + RETAINED_SYNC_QUEUE_TTL_MS);
    await clearSessionScopedClientState('manual');
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('expires failed archives but gives reactivated work a fresh retention window on logout', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    vi.setSystemTime(start);
    const archive = {
      ownerKey: ownerA,
      type: 'ARCHIVE_CUDYR' as const,
      timestamp: start,
      retryCount: 1,
      status: 'FAILED' as const,
      payload: { date: day.date },
      lastErrorAt: start,
    };
    await hospitalDB.syncQueue.add({ ...archive, key: 'cudyr:old', opId: 'old' });
    const id = await hospitalDB.syncQueue.add({ ...archive, key: 'cudyr:retry', opId: 'retry' });
    await clearSessionScopedClientState('manual');
    vi.setSystemTime(start + RETAINED_SYNC_QUEUE_TTL_MS - 1);
    await reconcileAuthorizedSessionOwner(ownerA);
    expect(await requeueQuarantinedTask(id, ownerA)).toBe(true);
    expect((await hospitalDB.syncQueue.get(id))?.retainedAt).toBeUndefined();
    vi.setSystemTime(start + RETAINED_SYNC_QUEUE_TTL_MS + 1);
    await clearSessionScopedClientState('manual');
    expect(await hospitalDB.syncQueue.toArray()).toMatchObject([
      { opId: 'retry', status: 'FAILED', retainedAt: Date.now() },
    ]);
  });
});
