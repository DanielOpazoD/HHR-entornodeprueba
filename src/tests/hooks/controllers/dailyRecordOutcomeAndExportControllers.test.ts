import type { SyncOutcome } from '@/application/daily-record/syncDailyRecordUseCase';
import type { SyncStatus } from '@/context/dailyRecordContextContracts';
import {
  getDailyRecordFreshnessStatus,
  markDailyRecordTabHidden,
  markDailyRecordTabVisible,
  resetDailyRecordFreshnessGateForTests,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import {
  applyPendingExplicitCensusPatch,
  clearPendingDailyRecordPatchesForTests,
  registerPendingDailyRecordPatch,
} from '@/hooks/controllers/dailyRecordPendingPatchController';
import {
  createDailyRecordQueryOptions,
  createDailyRecordSubscription,
  getDailyRecordQueryKey,
  setAuthoritativeDailyRecordRead,
  setDailyRecordQueryData,
} from '@/hooks/controllers/dailyRecordQueryController';
import { presentDailyRecordRefreshOutcome } from '@/hooks/controllers/dailyRecordRefreshOutcomeController';
import {
  assertDailyRecordWriteAccepted,
  DailyRecordWriteBlockedOutcomeError,
} from '@/hooks/controllers/dailyRecordWriteOutcomeGuard';
import {
  prepareRecordExport,
  waitForExportReadiness,
} from '@/hooks/controllers/exportReadinessController';
import { buildJsonImportNotifications } from '@/hooks/controllers/fileImportFeedbackController';
import { createDailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import type {
  DailyRecordQueryResult,
  DailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import {
  createApplicationDegraded,
  createApplicationFailed,
  createApplicationPartial,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('dailyRecordRefreshOutcomeController', () => {
  const emptySyncOutcome: SyncOutcome = {
    record: null,
  };

  describe('dailyRecordRefreshOutcomeController', () => {
    it('returns null channel for success', () => {
      expect(presentDailyRecordRefreshOutcome(createApplicationSuccess(emptySyncOutcome))).toEqual({
        channel: null,
      });
    });

    it('maps partial to warning', () => {
      const notice = presentDailyRecordRefreshOutcome(
        createApplicationPartial(
          {
            ...emptySyncOutcome,
            conflict: {
              kind: 'missing_remote_record',
              severity: 'warning',
              retryStrategy: 'manual_retry',
              recommendedAction: 'review_remote_record',
              runbook: 'docs/RUNBOOK_SYNC_RESILIENCE.md',
            },
          },
          [{ kind: 'unknown', message: 'partial warning', userSafeMessage: 'partial warning' }],
          { userSafeMessage: 'partial warning' }
        )
      );
      expect(notice.channel).toBe('warning');
      expect(notice.state).toBe('degraded');
      expect(notice.actionRequired).toBe(false);
      expect(notice.title).toBe('Registro remoto no disponible');
      expect(notice.message).toContain('Revisa el registro remoto');
    });

    it('maps degraded to warning', () => {
      const notice = presentDailyRecordRefreshOutcome(
        createApplicationDegraded(
          {
            ...emptySyncOutcome,
            conflict: {
              kind: 'remote_blocked',
              severity: 'warning',
              retryStrategy: 'manual_review',
              recommendedAction: 'continue_with_local_copy',
              runbook: 'docs/RUNBOOK_SYNC_RESILIENCE.md',
            },
          },
          [{ kind: 'unknown', message: 'degraded warning', userSafeMessage: 'degraded warning' }],
          { userSafeMessage: 'degraded warning' }
        )
      );
      expect(notice.channel).toBe('warning');
      expect(notice.state).toBe('degraded');
      expect(notice.actionRequired).toBe(false);
      expect(notice.title).toBe('Sincronización remota bloqueada');
      expect(notice.message).toContain('copia local');
    });

    it('maps retryable failure to a non-blocking retry warning', () => {
      const notice = presentDailyRecordRefreshOutcome(
        createApplicationFailed(
          {
            ...emptySyncOutcome,
            conflict: {
              kind: 'sync_failed',
              severity: 'error',
              retryStrategy: 'automatic_retry',
              recommendedAction: 'retry_sync',
              runbook: 'docs/RUNBOOK_SYNC_RESILIENCE.md',
            },
          },
          [{ kind: 'unknown', message: 'failed', userSafeMessage: 'failed' }],
          { userSafeMessage: 'failed' }
        )
      );
      expect(notice.channel).toBe('warning');
      expect(notice.state).toBe('retrying');
      expect(notice.actionRequired).toBe(false);
      expect(notice.title).toBe('Sincronización fallida');
      expect(notice.message).toContain('Intenta sincronizar nuevamente');
    });
  });
});

describe('dailyRecordRemoteBaseOrdering', () => {
  afterEach(() => {
    clearPendingDailyRecordPatchesForTests();
    resetDailyRecordFreshnessGateForTests();
  });

  describe.each(['query', 'null-recovery', 'null-recovery-error'] as const)(
    'remote census base with independent pending edits through %s',
    recovery => {
      it.each(['remote_authoritative'] as const)(
        'preserves the %s occupant across repeated local reads and an older remote snapshot',
        async consistencyState => {
          const date = '2026-10-27';
          const client = new QueryClient();
          const key = getDailyRecordQueryKey(date);
          const local = DataFactory.createMockDailyRecord(date, {
            lastUpdated: '2026-10-27T10:00:00.000Z',
          });
          local.beds.R1.clinicalEpisodeId = 'previous-episode';
          local.beds.R2.clinicalEpisodeId = 'independent-episode';
          const remote = structuredClone(local);
          remote.beds.R1.clinicalEpisodeId = 'current-episode';
          remote.beds.R2.pathology = 'Remote diagnosis';
          setDailyRecordQueryData(client, date, local);
          registerPendingDailyRecordPatch(date, {
            'beds.R2.pathology': 'Accepted pending diagnosis',
          });
          const reader = { getForDateWithMeta: vi.fn() };
          let publish!: (result: DailyRecordReadResult) => void;
          const stop = createDailyRecordSubscription(
            {
              ...reader,
              subscribeDetailed: (_date, callback) => {
                publish = callback;
                return () => {};
              },
            },
            date,
            client
          );
          try {
            if (consistencyState === 'remote_authoritative') {
              setAuthoritativeDailyRecordRead(client, date, remote);
            } else {
              publish(
                createDailyRecordReadResult(date, remote, 'firestore', {
                  consistencyState,
                  serverConfirmed: true,
                })
              );
            }
            const read = () => client.getQueryData<DailyRecordQueryResult>(key)!;
            expect(read().record?.beds.R1.clinicalEpisodeId).toBe('current-episode');
            expect(read().record?.beds.R2.pathology).toBe('Accepted pending diagnosis');
            expect(read().runtime.sourceOfTruth).toBe('local');
            resetDailyRecordFreshnessGateForTests();
            markDailyRecordTabHidden(0);
            markDailyRecordTabVisible(6 * 60 * 1000);
            reader.getForDateWithMeta.mockResolvedValue(
              createDailyRecordReadResult(date, local, 'indexeddb')
            );
            const options = {
              ...createDailyRecordQueryOptions(reader, date, client),
              staleTime: 0,
            };
            for (let attempt = 0; attempt < 2; attempt += 1) {
              await client.fetchQuery(options);
              expect(read().record?.beds.R1.clinicalEpisodeId).toBe('current-episode');
              expect(read().record?.beds.R2.pathology).toBe('Accepted pending diagnosis');
              expect(read().runtime.serverConfirmed).toBe(false);
              expect(getDailyRecordFreshnessStatus(date)).toBe('stale_due_to_inactivity');
            }
            reader.getForDateWithMeta.mockResolvedValue(
              createDailyRecordReadResult(date, local, 'indexeddb', {
                consistencyState: 'unavailable',
                conflictSummary: { kind: 'remote_unavailable', sourceOfTruth: 'local' },
              })
            );
            if (recovery === 'query') await client.fetchQuery(options);
            else {
              if (recovery === 'null-recovery-error') {
                reader.getForDateWithMeta.mockRejectedValueOnce(
                  new Error('Synthetic read failure')
                );
              }
              const previous = client.getQueryState(key);
              publish(createDailyRecordReadResult(date, null, 'not_found'));
              await vi.waitFor(() => expect(client.getQueryState(key)).not.toBe(previous));
            }
            if (recovery !== 'null-recovery-error') {
              expect(read().runtime.availabilityState).toBe('recoverable_local');
              expect(read().runtime.conflictSummary?.kind).toBe('remote_unavailable');
            }
            expect(read().record?.beds.R1.clinicalEpisodeId).toBe('current-episode');
            reader.getForDateWithMeta.mockResolvedValue(
              createDailyRecordReadResult(
                date,
                { ...local, lastUpdated: '2026-10-27T09:59:00.000Z' },
                'firestore',
                { serverConfirmed: true }
              )
            );
            await client.fetchQuery(options);
            expect(read().record?.beds.R1.clinicalEpisodeId).toBe('current-episode');
            expect(read().record?.beds.R2.pathology).toBe('Accepted pending diagnosis');
            expect(read().runtime.serverConfirmed).toBe(false);
            expect(getDailyRecordFreshnessStatus(date)).toBe('stale_due_to_inactivity');
            const newerLocal = { ...remote, lastUpdated: '2026-10-27T10:10:00.000Z' };
            reader.getForDateWithMeta.mockResolvedValue(
              createDailyRecordReadResult(date, newerLocal, 'indexeddb')
            );
            await client.fetchQuery(options);
            expect(read().record?.lastUpdated).toBe(newerLocal.lastUpdated);
            expect(read().runtime.serverConfirmed).toBe(false);

            const nextRemote = { ...remote, lastUpdated: '2026-10-27T10:05:00.000Z' };
            reader.getForDateWithMeta.mockResolvedValue(
              createDailyRecordReadResult(date, nextRemote, 'firestore', { serverConfirmed: true })
            );
            await client.fetchQuery(options);
            expect(read().record?.lastUpdated).toBe(nextRemote.lastUpdated);
            expect(getDailyRecordFreshnessStatus(date)).toBe('fresh_remote_confirmed');
            expect(applyPendingExplicitCensusPatch(date, nextRemote, local).beds.R2.pathology).toBe(
              'Accepted pending diagnosis'
            );
          } finally {
            stop?.();
            client.clear();
          }
        }
      );
    }
  );
});

describe('dailyRecordWriteOutcomeGuard', () => {
  const DATE = '2026-02-18';

  describe('dailyRecordWriteOutcomeGuard', () => {
    it.each<DailyRecordWriteResult>([
      { date: DATE, savedHere: true, state: 'confirmed', localCopy: 'current' },
      { date: DATE, savedHere: true, state: 'local', cause: 'retrying' },
      { date: DATE, savedHere: true, state: 'local', cause: 'merged' },
    ])('lets the census flow continue after $state ($cause$localCopy)', result => {
      expect(() => assertDailyRecordWriteAccepted(result)).not.toThrow();
    });

    it('rejects a blocked write with its own message', () => {
      const result: DailyRecordWriteResult = {
        date: DATE,
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        userSafeMessage: 'No se encontró un registro local válido para aplicar el cambio.',
      };

      expect(() => assertDailyRecordWriteAccepted(result)).toThrow(
        new DailyRecordWriteBlockedOutcomeError(result)
      );
      expect(() => assertDailyRecordWriteAccepted(result)).toThrow(
        'No se encontró un registro local válido para aplicar el cambio.'
      );
    });

    it('rejects an unrecoverable result instead of reporting a successful mutation', () => {
      const result: DailyRecordWriteResult = {
        date: DATE,
        savedHere: false,
        state: 'not_saved',
        reason: 'local_failed',
        userSafeMessage: 'La persistencia local no pudo confirmarse.',
      };

      expect(() => assertDailyRecordWriteAccepted(result)).toThrow(
        DailyRecordWriteBlockedOutcomeError
      );
    });
  });
});

describe('exportReadinessController', () => {
  const date = '2026-10-01';
  const record = { date } as DailyRecord;
  const setup = (initialStatus: SyncStatus) => {
    let time = 0;
    const state = { selectedDate: date, recordDate: date, syncStatus: initialStatus };
    const run = (onWait = (_time: number) => {}) =>
      waitForExportReadiness({
        expectedDate: date,
        readState: () => state,
        now: () => time,
        wait: async ms => {
          time += ms;
          onWait(time);
        },
      });
    return { state, run };
  };

  describe('export readiness', () => {
    it('blocks a save that never settles instead of exporting at the deadline', async () => {
      expect(await setup('saving').run()).toEqual({ status: 'blocked', reason: 'saving' });
    });

    it('allows an idle local snapshot without requiring remote persistence', async () => {
      expect((await setup('idle').run()).status).toBe('ready');
    });

    it('waits for the blur-triggered save and checks readiness again before printing', async () => {
      const { state, run } = setup('idle');
      const result = await run(time => {
        if (time === 50) state.syncStatus = 'saving';
        if (time === 300) state.syncStatus = 'saved';
      });
      expect(result.status).toBe('ready');
      if (result.status !== 'ready') throw new Error('Expected a settled save');
      expect(result.check()).toBeNull();
      state.syncStatus = 'saving';
      expect(result.check()).toBe('saving');
    });

    it.each(['error', 'date', 'record'] as const)(
      'blocks a %s change while waiting',
      async change => {
        const { state, run } = setup('saving');
        const result = await run(() => {
          if (change === 'error') state.syncStatus = 'error';
          if (change === 'date') state.selectedDate = '2026-10-02';
          if (change === 'record') state.recordDate = '2026-09-30';
        });
        expect(result).toEqual({
          status: 'blocked',
          reason: change === 'error' ? 'save_failed' : 'date_changed',
        });
      }
    );

    it('does not read or export a snapshot when flushing fails', async () => {
      const readRecord = vi.fn(() => record);
      const warning = vi.fn();
      const result = await prepareRecordExport({
        expectedDate: date,
        readRecord,
        warning,
        flushBeforeExport: async () => {
          throw new Error('local save failed');
        },
      });
      expect(result).toBeNull();
      expect(readRecord).not.toHaveBeenCalled();
      expect(warning).toHaveBeenCalledWith(
        'No se inició la exportación',
        expect.stringContaining('guardado falló')
      );
    });

    it('rechecks a save that starts between flushing and consuming the snapshot', async () => {
      const warning = vi.fn();
      const result = await prepareRecordExport({
        expectedDate: date,
        readRecord: () => record,
        warning,
        flushBeforeExport: async () => ({ status: 'ready', check: () => 'saving' }),
      });
      expect(result).toBeNull();
      expect(warning).toHaveBeenCalledWith(
        'No se inició la exportación',
        expect.stringContaining('sigue guardándose')
      );
    });
    it('requires a snapshot for daily exports while allowing an explicit monthly date range', async () => {
      const warning = vi.fn();
      const args = { expectedDate: date, readRecord: () => null, warning };
      expect(await prepareRecordExport(args)).toBeNull();
      expect(warning).toHaveBeenCalledWith(
        'No se inició la exportación',
        expect.stringContaining('No hay un censo')
      );
      const monthly = await prepareRecordExport({ ...args, allowEmptyRecord: true });
      expect(monthly?.record).toBeNull();
      expect(monthly?.canPrint()).toBe(true);
    });
  });
});

describe('fileImportFeedbackController', () => {
  describe('fileImportFeedbackController', () => {
    it('builds success, repair and skipped notifications', () => {
      const notifications = buildJsonImportNotifications({
        success: true,
        outcome: 'partial',
        importedCount: 3,
        repairedCount: 1,
        skippedEntries: ['2026-03-01', '2026-03-02'],
      });

      expect(notifications).toEqual([
        {
          channel: 'warning',
          title: 'Importación completada con observaciones',
          message: '3 registro(s) importado(s), 1 reparado(s) y 2 omitido(s).',
        },
        {
          channel: 'error',
          title: 'Algunos registros no se importaron',
          message: '2026-03-01, 2026-03-02',
        },
      ]);
    });

    it('warns about the imported days whose per-episode clinical data did not come back', () => {
      const notifications = buildJsonImportNotifications({
        success: true,
        outcome: 'partial',
        importedCount: 1,
        repairedCount: 0,
        skippedEntries: [],
        clinicalDerivedIncompleteDates: ['2026-11-02'],
      });

      expect(notifications).toContainEqual({
        channel: 'warning',
        title: 'Faltan datos clínicos por episodio',
        message:
          'No se restauraron el historial de signos vitales ni el punto de sincronización de Rayen de: 2026-11-02',
      });
    });
  });

  it('names every pending date through the existing import error notification', () => {
    expect(
      buildJsonImportNotifications({
        success: false,
        outcome: 'blocked',
        importedCount: 0,
        repairedCount: 0,
        skippedEntries: [],
        pendingDates: ['2026-10-24', '2026-10-25'],
      })
    ).toEqual([
      {
        channel: 'error',
        title: 'Error al importar datos',
        message:
          'Hay cambios sin enviar en: 2026-10-24, 2026-10-25. Reintente cuando sus envíos terminen.',
      },
    ]);
  });
});
