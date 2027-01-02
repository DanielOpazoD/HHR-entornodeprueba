import {
  setFirestoreEnabled,
  setFirestoreSyncState,
} from '@/services/repositories/repositoryConfig';
import * as session from '@/services/session/sessionStorageTransition';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  ConcurrencyError,
  FIELD_CHANGED_ELSEWHERE_MESSAGE,
  createFieldChangedElsewhereError,
} from '@/services/storage/syncErrorCatalog';
import { DataRegressionError, VersionMismatchError } from '@/utils/integrityGuard';

const { saveToIndexedDBMock } = vi.hoisted(() => ({
  saveToIndexedDBMock: vi.fn(),
}));

vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  saveRecord: saveToIndexedDBMock,
  saveRecordStrict: saveToIndexedDBMock,
}));

import { persistLocalAndAttemptRemoteSync } from '@/services/repositories/dailyRecordRemotePersistenceController';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const buildRecord = (date: string): DailyRecord =>
  ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: `${date}T10:00:00.000Z`,
    nurses: [],
    activeExtraBeds: [],
  }) as DailyRecord;

const buildAuthorityReceipt = () => ({
  recordState: {
    lastUpdated: '2026-05-23T10:30:00.000Z',
    meta: {
      revision: 2,
      lastMutationId: 'mutation-2',
      updatedAt: '2026-05-23T10:30:00.000Z',
    },
    record: asStoredDailyRecordShape({
      ...buildRecord('2026-05-23'),
      beds: { R1: { bedId: 'R1', patientName: 'Registro preservado por servidor' } },
      lastUpdated: '2026-05-23T10:30:00.000Z',
      meta: {
        revision: 2,
        lastMutationId: 'mutation-2',
        updatedAt: '2026-05-23T10:30:00.000Z',
      },
    }),
  },
});

afterEach(() => {
  setFirestoreEnabled(true);
});

describe('dailyRecordRemotePersistenceController', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setFirestoreEnabled(true);
    saveToIndexedDBMock.mockResolvedValue({
      ok: true,
      operation: 'save',
      store: 'indexeddb',
      dates: ['2026-05-23'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('persists locally and skips remote write only in explicit manual_override local-only mode', async () => {
    setFirestoreSyncState({ mode: 'local_only', reason: 'manual_override' });
    const remoteWrite = vi.fn();

    const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
      authoringSession: captureAuthoringSession(),
      change: { date: '2026-05-23', record: buildRecord('2026-05-23'), changedPaths: ['*'] },
      remote: { remoteWrite, onRemoteFailure: vi.fn() },
    });

    expect(result).toBe('continue');
    expect(saveToIndexedDBMock).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-05-23' })
    );
    expect(remoteWrite).not.toHaveBeenCalled();
    expect(state).toMatchObject({ savedHere: true, state: 'local', cause: 'stored' });
  });

  it('returns local_failed in manual_override mode when IndexedDB persistence fails', async () => {
    setFirestoreSyncState({ mode: 'local_only', reason: 'manual_override' });
    const localError = new Error('indexeddb quota exceeded');
    saveToIndexedDBMock.mockResolvedValue({
      ok: false,
      operation: 'save',
      store: 'none',
      dates: ['2026-05-23'],
      error: localError,
      userSafeMessage: 'No fue posible guardar el registro local.',
    });
    const remoteWrite = vi.fn();

    const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
      authoringSession: captureAuthoringSession(),
      change: { date: '2026-05-23', record: buildRecord('2026-05-23'), changedPaths: ['*'] },
      remote: { remoteWrite, onRemoteFailure: vi.fn() },
    });

    expect(result).toBe('return');
    expect(remoteWrite).not.toHaveBeenCalled();
    expect(state).toMatchObject({
      savedHere: false,
      state: 'not_saved',
      reason: 'local_failed',
      blockingError: localError,
      userSafeMessage: 'No fue posible guardar el registro local.',
    });
  });

  it('blocks writes offline without touching IndexedDB when Firestore is disabled without manual_override', async () => {
    setFirestoreEnabled(false);
    const remoteWrite = vi.fn();

    const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
      authoringSession: captureAuthoringSession(),
      change: { date: '2026-05-23', record: buildRecord('2026-05-23'), changedPaths: ['*'] },
      remote: { remoteWrite, onRemoteFailure: vi.fn() },
    });

    expect(result).toBe('return');
    expect(remoteWrite).not.toHaveBeenCalled();
    expect(saveToIndexedDBMock).not.toHaveBeenCalled();
    expect(state).toMatchObject({
      savedHere: false,
      state: 'not_saved',
      reason: 'blocked',
      userSafeMessage:
        'Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
    });
  });

  it('throws when Firestore is disabled for a remoteAuthorityFirst write', async () => {
    setFirestoreSyncState({ mode: 'local_only', reason: 'manual_override' });
    const remoteWrite = vi.fn();

    await expect(
      persistLocalAndAttemptRemoteSync({
        authoringSession: captureAuthoringSession(),
        change: { date: '2026-05-23', record: buildRecord('2026-05-23'), changedPaths: ['*'] },
        remote: { remoteWrite, onRemoteFailure: vi.fn() },
        policy: { remoteAuthorityFirst: true },
      })
    ).rejects.toThrow('La autoridad remota no está disponible para esta escritura clínica.');

    expect(remoteWrite).not.toHaveBeenCalled();
    expect(saveToIndexedDBMock).not.toHaveBeenCalled();
  });

  it('commits online first and mirrors the confirmed record to IndexedDB', async () => {
    const order: string[] = [];
    const remoteWrite = vi.fn().mockImplementation(async () => {
      order.push('remote');
      return undefined;
    });
    saveToIndexedDBMock.mockImplementation(async () => {
      order.push('local');
      return {
        ok: true,
        operation: 'save',
        store: 'indexeddb',
        dates: ['2026-05-23'],
      };
    });

    const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
      authoringSession: captureAuthoringSession(),
      change: {
        date: '2026-05-23',
        record: buildRecord('2026-05-23'),
        changedPaths: ['*'],
        expectedVersion: '2026-05-23T10:00:00.000Z',
      },
      remote: { remoteWrite, onRemoteFailure: vi.fn() },
    });

    expect(result).toBe('continue');
    expect(order).toEqual(['remote', 'local']);
    expect(remoteWrite).toHaveBeenCalledTimes(1);
    expect(saveToIndexedDBMock).toHaveBeenCalledWith(
      expect.objectContaining({ date: '2026-05-23' })
    );
    expect(state).toMatchObject({ savedHere: true, state: 'confirmed', localCopy: 'current' });
  });

  it('mirrors the authoritative server receipt to IndexedDB when remoteWrite returns recordState', async () => {
    const receipt = buildAuthorityReceipt();
    const remoteWrite = vi.fn().mockResolvedValue(receipt);

    const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
      authoringSession: captureAuthoringSession(),
      change: {
        date: '2026-05-23',
        record: buildRecord('2026-05-23'),
        changedPaths: ['*'],
        expectedVersion: '2026-05-23T10:00:00.000Z',
      },
      remote: { remoteWrite, onRemoteFailure: vi.fn() },
    });

    expect(result).toBe('continue');
    expect(remoteWrite).toHaveBeenCalledTimes(1);
    expect(saveToIndexedDBMock).toHaveBeenCalledWith(
      expect.objectContaining({
        beds: { R1: expect.objectContaining({ patientName: 'Registro preservado por servidor' }) },
        lastUpdated: '2026-05-23T10:30:00.000Z',
      })
    );
    expect(state).toMatchObject({
      savedHere: true,
      state: 'confirmed',
      localCopy: 'current',
      confirmedRecord: receipt.recordState.record,
    });
  });

  it.each([false, true])(
    'returns confirmed with localCopy stale when IndexedDB mirror fails after server commit (remoteAuthorityFirst=%s)',
    async remoteAuthorityFirst => {
      const localError = new Error('indexeddb quota exceeded');
      saveToIndexedDBMock.mockResolvedValue({
        ok: false,
        operation: 'save',
        store: 'none',
        dates: ['2026-05-23'],
        error: localError,
        userSafeMessage: 'No fue posible guardar el registro local.',
      });
      const receipt = buildAuthorityReceipt();

      const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
        authoringSession: captureAuthoringSession(),
        change: {
          date: '2026-05-23',
          record: buildRecord('2026-05-23'),
          changedPaths: ['beds.R1.vitalSigns'],
        },
        remote: {
          remoteWrite: vi.fn().mockResolvedValue(remoteAuthorityFirst ? receipt : undefined),
          onRemoteFailure: vi.fn(),
        },
        policy: { remoteAuthorityFirst },
      });

      expect(result).toBe('return');
      expect(state).toMatchObject({
        savedHere: false,
        state: 'confirmed',
        localCopy: 'stale',
        blockingError: localError,
      });
      if (remoteAuthorityFirst) {
        expect(state.confirmedRecord).toBe(receipt.recordState.record);
      }
      expect(state.userSafeMessage).toContain('guardados en el servidor');
    }
  );

  it('preserves confirmedRecord and returns localCopy stale when local adoption throws after confirmation', async () => {
    const adoptionError = new Error('synthetic local adoption failure');
    const receipt = buildAuthorityReceipt();

    const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
      authoringSession: captureAuthoringSession(),
      change: {
        date: '2026-05-23',
        record: buildRecord('2026-05-23'),
        changedPaths: ['*'],
        expectedVersion: '2026-05-23T10:00:00.000Z',
      },
      remote: { remoteWrite: vi.fn().mockResolvedValue(receipt), onRemoteFailure: vi.fn() },
      adoption: {
        adoptRemoteAuthorityRecord: vi.fn().mockRejectedValue(adoptionError),
      },
    });

    expect(result).toBe('return');
    expect(state).toMatchObject({
      savedHere: false,
      state: 'confirmed',
      localCopy: 'stale',
      confirmedRecord: receipt.recordState.record,
      blockingError: adoptionError,
    });
    expect(saveToIndexedDBMock).not.toHaveBeenCalled();
  });

  it('commits guarded writes remotely before local persistence', async () => {
    const order: string[] = [];
    const remoteWrite = vi.fn().mockImplementation(async () => {
      order.push('remote');
      return buildAuthorityReceipt();
    });
    saveToIndexedDBMock.mockImplementation(async () => {
      order.push('local');
      return {
        ok: true,
        operation: 'save',
        store: 'indexeddb',
        dates: ['2026-05-23'],
      };
    });

    const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
      authoringSession: captureAuthoringSession(),
      change: {
        date: '2026-05-23',
        record: buildRecord('2026-05-23'),
        changedPaths: ['beds.R1.vitalSigns'],
      },
      remote: { remoteWrite, onRemoteFailure: vi.fn() },
      policy: { remoteAuthorityFirst: true },
    });

    expect(result).toBe('continue');
    expect(order).toEqual(['remote', 'local']);
    expect(saveToIndexedDBMock).toHaveBeenCalledWith(
      expect.objectContaining({
        lastUpdated: '2026-05-23T10:30:00.000Z',
        meta: expect.objectContaining({ revision: 2, lastMutationId: 'mutation-2' }),
        beds: { R1: expect.objectContaining({ patientName: 'Registro preservado por servidor' }) },
      })
    );
    expect(state).toMatchObject({ savedHere: true, state: 'confirmed', localCopy: 'current' });
  });

  it('does not cache a confirmed-required write when the server omits its authoritative record state', async () => {
    const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
      authoringSession: captureAuthoringSession(),
      change: {
        date: '2026-05-23',
        record: buildRecord('2026-05-23'),
        changedPaths: ['beds.R1.vitalSigns'],
      },
      remote: { remoteWrite: vi.fn().mockResolvedValue(undefined), onRemoteFailure: vi.fn() },
      policy: { remoteAuthorityFirst: true, requireConfirmedRecord: true },
    });

    expect(result).toBe('return');
    expect(saveToIndexedDBMock).not.toHaveBeenCalled();
    expect(state).toMatchObject({ savedHere: false, state: 'confirmed', localCopy: 'stale' });
    expect(state.blockingError?.message).toBe(
      'La autoridad remota no devolvió la versión confirmada del registro.'
    );
    expect(state.userSafeMessage).toContain('guardados en el servidor');
  });

  it('rethrows a guarded write rejected by remote authority without writing locally', async () => {
    const rejection = new Error('policy changed');
    const onRemoteFailure = vi.fn();

    await expect(
      persistLocalAndAttemptRemoteSync({
        authoringSession: captureAuthoringSession(),
        change: {
          date: '2026-05-23',
          record: buildRecord('2026-05-23'),
          changedPaths: ['beds.R1.vitalSigns'],
        },
        remote: { remoteWrite: vi.fn().mockRejectedValue(rejection), onRemoteFailure },
        policy: { remoteAuthorityFirst: true },
      })
    ).rejects.toBe(rejection);

    expect(onRemoteFailure).toHaveBeenCalledWith(rejection);
    expect(saveToIndexedDBMock).not.toHaveBeenCalled();
  });

  describe('online-first remote failures block without local persistence', () => {
    const baseChange = {
      date: '2026-05-23',
      record: buildRecord('2026-05-23'),
      changedPaths: ['beds.R1.patientName'],
      expectedVersion: '2026-05-23T10:00:00.000Z',
    };

    it('returns blocked with offline message on network failure', async () => {
      const networkError = Object.assign(new Error('network down'), { code: 'unavailable' });
      const onRemoteFailure = vi.fn();

      const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
        authoringSession: captureAuthoringSession(),
        change: baseChange,
        remote: { remoteWrite: vi.fn().mockRejectedValue(networkError), onRemoteFailure },
      });

      expect(result).toBe('return');
      expect(onRemoteFailure).toHaveBeenCalledWith(networkError);
      expect(saveToIndexedDBMock).not.toHaveBeenCalled();
      expect(state).toMatchObject({
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        blockingError: networkError,
        userSafeMessage:
          'Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
      });
    });

    it('returns blocked with generic message on non-network remote rejection', async () => {
      const remoteError = Object.assign(new Error('permission denied'), {
        code: 'permission-denied',
      });
      const onRemoteFailure = vi.fn();

      const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
        authoringSession: captureAuthoringSession(),
        change: baseChange,
        remote: { remoteWrite: vi.fn().mockRejectedValue(remoteError), onRemoteFailure },
      });

      expect(result).toBe('return');
      expect(onRemoteFailure).toHaveBeenCalledWith(remoteError);
      expect(saveToIndexedDBMock).not.toHaveBeenCalled();
      expect(state).toMatchObject({
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        blockingError: remoteError,
        userSafeMessage:
          'No fue posible confirmar el cambio en el servidor. Revisa el censo y reintenta.',
      });
    });

    it('marks concurrencyConflict and uses reclassification message when allowConflictAutoMerge is false', async () => {
      const conflict = new ConcurrencyError('concurrent reclassification', 'version_mismatch');

      const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
        authoringSession: captureAuthoringSession(),
        change: { ...baseChange, changedPaths: ['discharges', 'cma'] },
        remote: { remoteWrite: vi.fn().mockRejectedValue(conflict), onRemoteFailure: vi.fn() },
        policy: { allowConflictAutoMerge: false },
      });

      expect(result).toBe('return');
      expect(saveToIndexedDBMock).not.toHaveBeenCalled();
      expect(state).toMatchObject({
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        concurrencyConflict: true,
        blockingError: conflict,
        userSafeMessage:
          'El egreso fue modificado por otro usuario. Recarga el censo antes de reclasificarlo.',
      });
    });

    it('surfaces FIELD_CHANGED_ELSEWHERE_MESSAGE when another device changed the same field', async () => {
      const conflict = createFieldChangedElsewhereError();

      const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
        authoringSession: captureAuthoringSession(),
        change: { ...baseChange, changedPaths: ['handoffNovedadesNightShift'] },
        remote: { remoteWrite: vi.fn().mockRejectedValue(conflict), onRemoteFailure: vi.fn() },
      });

      expect(result).toBe('return');
      expect(saveToIndexedDBMock).not.toHaveBeenCalled();
      expect(state).toMatchObject({
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        concurrencyConflict: true,
        blockingError: conflict,
        userSafeMessage: FIELD_CHANGED_ELSEWHERE_MESSAGE,
      });
    });

    it.each([
      new DataRegressionError('Synthetic regression', 1, 2),
      new VersionMismatchError('Synthetic version mismatch'),
    ])('preserves domain guard message for $name', async guardError => {
      const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
        authoringSession: captureAuthoringSession(),
        change: baseChange,
        remote: { remoteWrite: vi.fn().mockRejectedValue(guardError), onRemoteFailure: vi.fn() },
      });

      expect(result).toBe('return');
      expect(saveToIndexedDBMock).not.toHaveBeenCalled();
      expect(state).toMatchObject({
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        blockingError: guardError,
        userSafeMessage: guardError.message,
      });
      expect(state.concurrencyConflict).toBeUndefined();
    });
  });

  describe('a session that ended before the write finished', () => {
    const departedSession = { ownerKey: 'user:synthetic-departed', generation: 'departed' };
    const change = {
      date: '2026-05-23',
      record: buildRecord('2026-05-23'),
      changedPaths: ['handoffNovedadesNightShift'],
      expectedVersion: '2026-05-23T10:00:00.000Z',
    };

    it.each([true, false])(
      'stops a retry when the author changes during the server read (server first %s)',
      async remoteAuthorityFirst => {
        const generation = vi.spyOn(session, 'getSessionGeneration');
        const retryRemoteWriteOnStaleVersion = vi.fn();
        try {
          const { next, result } = await persistLocalAndAttemptRemoteSync({
            change,
            authoringSession: captureAuthoringSession(),
            policy: { remoteAuthorityFirst },
            remote: {
              remoteWrite: vi
                .fn()
                .mockRejectedValue(Object.assign(new Error('stale'), { name: 'ConcurrencyError' })),
              readRemoteConfirmedRecord: async () => {
                generation.mockReturnValue('another-session');
                return buildAuthorityReceipt().recordState.record;
              },
              onRemoteFailure: vi.fn(),
            },
            staleVersion: {
              retryRemoteWriteOnStaleVersion,
              canRebaseStaleVersionConflict: () => true,
            },
          });
          expect(next).toBe('return');
          expect(retryRemoteWriteOnStaleVersion).not.toHaveBeenCalled();
          expect(saveToIndexedDBMock).not.toHaveBeenCalled();
          expect(result).toMatchObject({
            state: 'not_saved',
            reason: 'session_changed',
            savedHere: false,
          });
        } finally {
          generation.mockRestore();
        }
      }
    );

    it.each([true, false])(
      'does not send or store when the session ended before dispatch (server first %s)',
      async remoteAuthorityFirst => {
        const remoteWrite = vi.fn();

        const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
          authoringSession: departedSession,
          change,
          remote: { remoteWrite, onRemoteFailure: vi.fn() },
          policy: { remoteAuthorityFirst },
        });

        expect(result).toBe('return');
        expect(remoteWrite).not.toHaveBeenCalled();
        expect(saveToIndexedDBMock).not.toHaveBeenCalled();
        expect(state).toMatchObject({
          savedHere: false,
          state: 'not_saved',
          reason: 'session_changed',
        });
      }
    );

    it('returns session_changed when the session ends while remoteWrite fails', async () => {
      const generation = vi.spyOn(session, 'getSessionGeneration');
      const onRemoteFailure = vi.fn();
      try {
        const { next: result, result: state } = await persistLocalAndAttemptRemoteSync({
          authoringSession: captureAuthoringSession(),
          change,
          remote: {
            remoteWrite: vi.fn(async () => {
              generation.mockReturnValue('another-session');
              throw new Error('network down');
            }),
            onRemoteFailure,
          },
        });

        expect(result).toBe('return');
        expect(onRemoteFailure).not.toHaveBeenCalled();
        expect(saveToIndexedDBMock).not.toHaveBeenCalled();
        expect(state).toMatchObject({
          savedHere: false,
          state: 'not_saved',
          reason: 'session_changed',
        });
      } finally {
        generation.mockRestore();
      }
    });
  });
});
