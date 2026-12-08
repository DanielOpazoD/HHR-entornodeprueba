import { createEmptyPatient } from '@/domain/patient/patientFactory';
import {
  resolveCensusEmptyStateDiagnostic,
  shouldRecordCensusEmptyStateDiagnostic,
} from '@/features/census/controllers/censusEmptyStateDiagnostic';
import {
  resolveDailyRecordBootstrapPhase,
  shouldAttemptTodayEmptyRecovery,
} from '@/hooks/controllers/dailyRecordBootstrapController';
import {
  DailyRecordFreshnessGateError,
  ensureDailyRecordRemoteFreshness,
  markDailyRecordRemoteConfirmed,
  markDailyRecordTabHidden,
  markDailyRecordTabVisible,
  resetDailyRecordFreshnessGateForTests,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import { assertHydratedRemotePatchCanProceed } from '@/hooks/controllers/dailyRecordMutationFreshnessController';
import {
  clearOperationalTelemetryEvents,
  getOperationalTelemetryEvents,
} from '@/services/observability/operationalTelemetryRecorder';
import { createDailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import type { DailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { getSyncClientId } from '@/services/storage/sync/syncMutationIdentity';
import {
  parseOperationalTelemetryBody,
  shouldAlertOperationalTelemetry,
} from '@/shared/observability/operationalTelemetryIngestPolicy';
import { sanitizeOperationalTelemetryEvent } from '@/shared/observability/operationalTelemetryPrivacy';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { PatientStatus } from '@/types/domain/patientClassification';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('dailyRecordBootstrapController', () => {
  describe('dailyRecordBootstrapController', () => {
    it('classifies bootstrap phases with a single policy', () => {
      expect(
        resolveDailyRecordBootstrapPhase({
          remoteSyncStatus: 'bootstrapping',
          record: null,
          runtime: null,
          gracePeriodExpired: false,
        })
      ).toBe('remote_runtime_bootstrapping');

      expect(
        resolveDailyRecordBootstrapPhase({
          remoteSyncStatus: 'ready',
          record: null,
          runtime: null,
          gracePeriodExpired: false,
        })
      ).toBe('remote_record_bootstrapping');

      expect(
        resolveDailyRecordBootstrapPhase({
          remoteSyncStatus: 'ready',
          record: null,
          runtime: null,
          gracePeriodExpired: true,
        })
      ).toBe('remote_record_timeout');

      expect(
        resolveDailyRecordBootstrapPhase({
          remoteSyncStatus: 'ready',
          record: null,
          runtime: {
            serverConfirmed: true,
            date: '2025-01-08',
            availabilityState: 'confirmed_missing',
            consistencyState: 'missing',
            sourceOfTruth: 'none',
            retryability: 'not_applicable',
            recoveryAction: 'none',
            conflictSummary: { kind: 'remote_missing', sourceOfTruth: 'none' },
            observabilityTags: ['daily_record'],
            repairApplied: false,
          },
          gracePeriodExpired: false,
        })
      ).toBe('confirmed_empty');
    });

    it('does not confirm an empty day before the remote runtime can verify it', () => {
      expect(
        resolveDailyRecordBootstrapPhase({
          remoteSyncStatus: 'local_only',
          record: null,
          runtime: {
            serverConfirmed: true,
            date: '2025-01-08',
            availabilityState: 'confirmed_missing',
            consistencyState: 'missing',
            sourceOfTruth: 'none',
            retryability: 'not_applicable',
            recoveryAction: 'none',
            conflictSummary: null,
            observabilityTags: ['daily_record'],
            repairApplied: false,
          },
          gracePeriodExpired: false,
        })
      ).toBe('remote_record_timeout');
    });

    it('marks only pending phases as recoverable bootstrap states', () => {
      expect(
        shouldAttemptTodayEmptyRecovery({
          currentDateString: '2025-01-01',
          todayDateString: '2025-01-01',
          bootstrapPhase: 'remote_record_timeout',
        })
      ).toBe(true);
      expect(
        shouldAttemptTodayEmptyRecovery({
          currentDateString: '2025-01-01',
          todayDateString: '2025-01-01',
          bootstrapPhase: 'remote_record_bootstrapping',
        })
      ).toBe(false);
    });

    it('describes confirmed empty census days as a remote/local miss instead of a generic blank day', () => {
      expect(
        resolveCensusEmptyStateDiagnostic({
          branch: 'empty',
          currentDateString: '2026-05-10',
          todayDateString: '2026-05-10',
          isAuthenticated: true,
          bootstrapPhase: 'confirmed_empty',
        })
      ).toEqual({
        source: 'remote_missing',
        message:
          'Firebase y la copia local no tienen registro para esta fecha. Crea el dia solo si corresponde iniciar un censo nuevo.',
      });
    });

    it('keeps pending and local-only empty states distinguishable for diagnostics', () => {
      expect(
        resolveCensusEmptyStateDiagnostic({
          branch: 'empty',
          currentDateString: '2026-05-10',
          todayDateString: '2026-05-10',
          isAuthenticated: true,
          bootstrapPhase: 'remote_record_timeout',
        })
      ).toMatchObject({
        source: 'local_cache_empty',
        message: expect.stringContaining('No se pudo comprobar'),
      });

      expect(
        resolveCensusEmptyStateDiagnostic({
          branch: 'empty',
          currentDateString: '2026-05-10',
          todayDateString: '2026-05-10',
          isAuthenticated: false,
          bootstrapPhase: 'local_only',
        })
      ).toMatchObject({
        source: 'local_cache_empty',
        message: expect.stringContaining('copia local'),
      });
    });

    it('prioritizes post-deploy and date diagnostics when those signals are explicit', () => {
      expect(
        resolveCensusEmptyStateDiagnostic({
          branch: 'empty',
          currentDateString: '2026-05-10',
          todayDateString: '2026-05-10',
          isAuthenticated: true,
          bootstrapPhase: 'remote_record_bootstrapping',
          hasPostDeployRefreshMarker: true,
        }).source
      ).toBe('post_deploy_refresh');

      expect(
        resolveCensusEmptyStateDiagnostic({
          branch: 'empty',
          currentDateString: '2026-05-09',
          todayDateString: '2026-05-10',
          isAuthenticated: true,
          bootstrapPhase: 'confirmed_empty',
        }).source
      ).toBe('date_mismatch');
    });

    it('records diagnostics only when the empty branch is visible', () => {
      expect(
        shouldRecordCensusEmptyStateDiagnostic({
          branch: 'register',
          source: 'remote_missing',
          isVisible: true,
        })
      ).toBe(false);

      expect(
        shouldRecordCensusEmptyStateDiagnostic({
          branch: 'empty',
          source: 'sync_pending',
          isVisible: false,
        })
      ).toBe(false);

      expect(
        shouldRecordCensusEmptyStateDiagnostic({
          branch: 'empty',
          source: 'remote_missing',
          isVisible: true,
        })
      ).toBe(true);
    });
  });

  it('reports a failed remote read rather than pending even without a runtime result', () => {
    expect(
      resolveDailyRecordBootstrapPhase({
        remoteSyncStatus: 'ready',
        record: null,
        runtime: null,
        gracePeriodExpired: false,
        isError: true,
      })
    ).toBe('remote_record_timeout');
  });
  it('does not let a stale post-deploy marker hide confirmed absence or a read error', () => {
    const input = {
      branch: 'empty' as const,
      currentDateString: '2026-10-19',
      todayDateString: '2026-10-19',
      isAuthenticated: true,
      hasPostDeployRefreshMarker: true,
    };
    expect(
      resolveCensusEmptyStateDiagnostic({ ...input, bootstrapPhase: 'confirmed_empty' }).source
    ).toBe('remote_missing');
    expect(
      resolveCensusEmptyStateDiagnostic({ ...input, bootstrapPhase: 'remote_record_timeout' })
        .source
    ).toBe('local_cache_empty');
  });
});

describe('dailyRecordFreshnessGateTelemetryController', () => {
  describe('dailyRecordFreshnessGate clinical input block telemetry', () => {
    const date = '2026-05-17';

    beforeEach(() => {
      localStorage.setItem(SESSION_OWNER_KEY, 'user:synthetic-diagnostics');
      setSessionGeneration('synthetic-diagnostics', 'user:synthetic-diagnostics');
      vi.useFakeTimers();
      vi.setSystemTime(1_000);
      resetDailyRecordFreshnessGateForTests();
      clearOperationalTelemetryEvents();
    });

    afterEach(() => {
      resetDailyRecordFreshnessGateForTests();
      clearOperationalTelemetryEvents();
      vi.useRealTimers();
    });

    it('records clinical input block start and duration when stale resume is confirmed', () => {
      markDailyRecordTabHidden(1_000);
      markDailyRecordTabVisible(1_000 + 6 * 60 * 1_000);

      markDailyRecordRemoteConfirmed(date, {
        source: 'subscription',
        confirmedAt: 1_000 + 6 * 60 * 1_000 + 425,
      });

      expect(getOperationalTelemetryEvents()).toContainEqual(
        expect.objectContaining({
          operation: 'daily_record_clinical_inputs_block_started',
          status: 'degraded',
          context: expect.objectContaining({
            date,
            reason: 'stale_due_to_inactivity',
            resumeEpoch: 1,
          }),
        })
      );
      expect(getOperationalTelemetryEvents()).toContainEqual(
        expect.objectContaining({
          operation: 'daily_record_clinical_inputs_block_completed',
          status: 'success',
          context: expect.objectContaining({
            date,
            endedWith: 'fresh_remote_confirmed',
            blockedForMs: 425,
          }),
        })
      );
      markDailyRecordRemoteConfirmed(date, { source: 'subscription' });
      expect(
        getOperationalTelemetryEvents().filter(
          event => event.operation === 'daily_record_clinical_inputs_block_completed'
        )
      ).toHaveLength(1);
    });

    it('records the time spent reading before recovery, and keeps the safe duration through ingestion', async () => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const record = DataFactory.createMockDailyRecord(date);
      markDailyRecordTabHidden();
      vi.advanceTimersByTime(6 * 60 * 1_000);
      markDailyRecordTabVisible();

      const check = ensureDailyRecordRemoteFreshness({
        date,
        queryClient,
        reason: 'resume',
        queryFn: () =>
          new Promise(resolve => {
            setTimeout(
              () =>
                resolve(
                  createDailyRecordQueryResult(record, {
                    serverConfirmed: true,
                    date,
                    availabilityState: 'resolved',
                    consistencyState: 'remote_authoritative',
                    sourceOfTruth: 'remote',
                    retryability: 'not_applicable',
                    recoveryAction: 'none',
                    conflictSummary: null,
                    observabilityTags: [],
                    repairApplied: false,
                  })
                ),
              750
            );
          }),
      });
      await vi.advanceTimersByTimeAsync(750);
      await check;

      const completion = getOperationalTelemetryEvents().find(
        event => event.operation === 'daily_record_clinical_inputs_block_completed'
      );
      expect(completion).toMatchObject({ status: 'success', context: { blockedForMs: 750 } });
      const received = parseOperationalTelemetryBody(
        JSON.stringify({
          source: 'hhr_operational_telemetry',
          event: sanitizeOperationalTelemetryEvent(completion ?? {}),
        })
      );
      expect(received).toMatchObject({ ok: true, event: { context: { blockedForMs: 750 } } });
      if (!received.ok) throw new Error('Recovery telemetry was rejected');
      expect(shouldAlertOperationalTelemetry(received.event)).toBe(false);
      queryClient.clear();
    });

    it('records clinical input block failure duration when the latest data cannot be confirmed', async () => {
      const queryClient = new QueryClient();
      const record = DataFactory.createMockDailyRecord(date);

      markDailyRecordTabHidden(5_000);
      markDailyRecordTabVisible(5_000 + 6 * 60 * 1_000);

      await expect(
        ensureDailyRecordRemoteFreshness({
          date,
          queryClient,
          reason: 'clinical_patch',
          now: 5_000 + 6 * 60 * 1_000 + 100,
          queryFn: () =>
            Promise.resolve(
              createDailyRecordQueryResult(record, {
                serverConfirmed: false,
                date,
                availabilityState: 'temporarily_unavailable',
                consistencyState: 'unavailable',
                sourceOfTruth: 'none',
                retryability: 'automatic_retry',
                recoveryAction: 'defer_remote_sync',
                conflictSummary: {
                  kind: 'remote_unavailable',
                  sourceOfTruth: 'local',
                  localTimestamp: record.lastUpdated,
                  message: 'Firebase no disponible',
                },
                observabilityTags: ['daily_record', 'read', 'remote_unavailable'],
                repairApplied: false,
              })
            ),
        })
      ).rejects.toThrow('Estamos verificando los últimos datos');

      expect(getOperationalTelemetryEvents()).toContainEqual(
        expect.objectContaining({
          operation: 'daily_record_clinical_inputs_block_failed',
          status: 'degraded',
          context: expect.objectContaining({
            date,
            reason: 'clinical_patch',
            blockedForMs: expect.any(Number),
          }),
        })
      );
    });
  });
});

describe('dailyRecordFreshnessOwnWriteBypass', () => {
  const DATE = '2026-08-30';

  const buildRecord = (overrides: Partial<DailyRecord> = {}): DailyRecord =>
    DataFactory.createMockDailyRecord(DATE, {
      lastUpdated: '2026-08-30T10:00:00.000Z',
      beds: {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Uno',
          status: PatientStatus.ESTABLE,
        },
        R2: {
          ...createEmptyPatient('R2'),
          patientName: 'Paciente Dos',
          status: PatientStatus.ESTABLE,
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      ...overrides,
    });

  const buildHydratedFreshness = (record: DailyRecord): DailyRecordQueryResult =>
    ({
      record,
      runtime: {
        conflictSummary: {
          kind: 'hydrated_from_remote',
          localTimestamp: '2026-08-30T10:00:00.000Z',
          remoteTimestamp: record.lastUpdated,
        },
      },
    }) as unknown as DailyRecordQueryResult;

  describe('assertHydratedRemotePatchCanProceed · bypass de confirmaciones propias', () => {
    beforeEach(() => {
      resetDailyRecordFreshnessGateForTests();
    });

    const runGate = (hydratedRecord: DailyRecord) => {
      // La mutación partió antes de que llegara la confirmación nueva.
      const remoteConfirmedAtBeforeMutation = 1_000;
      markDailyRecordRemoteConfirmed(DATE, {
        source: 'write',
        remoteLastUpdated: hydratedRecord.lastUpdated,
        confirmedRecord: hydratedRecord,
      });
      return () =>
        assertHydratedRemotePatchCanProceed({
          date: DATE,
          attemptedPatch: { 'beds.R2.status': 'Grave' },
          previousRecord: buildRecord(),
          freshness: buildHydratedFreshness(hydratedRecord),
          remoteConfirmedAtBeforeMutation,
        });
    };

    it.each(['independent field', 'newborn', 'first admission'] as const)(
      'allows %s through the real hydration guard',
      scenario => {
        const previous = buildRecord();
        const hydrated = buildRecord({
          lastUpdated: '2026-08-30T10:00:05.000Z',
          beds: structuredClone(previous.beds),
        });
        let patch: DailyRecordPatch;
        if (scenario === 'first admission') {
          previous.beds.R2 = createEmptyPatient('R2');
          hydrated.beds.R2 = { ...createEmptyPatient('R2'), patientName: 'Paciente Nuevo' };
          patch = { 'beds.R2.patientName': 'Paciente Nuevo', 'beds.R2.status': 'Estable' };
        } else {
          hydrated.beds.R2.pathology = 'Diagnóstico confirmado';
          patch =
            scenario === 'newborn'
              ? { 'beds.R2.clinicalCrib.patientName': 'RN de Paciente Dos' }
              : { 'beds.R2.status': 'Grave' };
        }
        markDailyRecordRemoteConfirmed(DATE, { source: 'write', confirmedAt: 2_000 });
        expect(() =>
          assertHydratedRemotePatchCanProceed({
            date: DATE,
            attemptedPatch: patch,
            previousRecord: previous,
            freshness: buildHydratedFreshness(hydrated),
            remoteConfirmedAtBeforeMutation: 1_000,
          })
        ).not.toThrow();
      }
    );

    it('no descarta una edición cuando la confirmación nueva es de este mismo cliente', () => {
      // El eco de la edición anterior del propio usuario (misma cama, mismo grupo
      // clínico) no debe botar la siguiente edición de la ráfaga.
      const hydrated = buildRecord({
        lastUpdated: '2026-08-30T10:00:05.000Z',
        beds: {
          R1: { bedId: 'R1', patientName: 'Paciente Uno', status: 'Estable' },
          R2: { bedId: 'R2', patientName: 'Paciente Dos', status: 'De cuidado' },
        },
        meta: { revision: 7, lastWriterClientId: getSyncClientId() },
      } as unknown as Partial<DailyRecord>);

      expect(runGate(hydrated)).not.toThrow();
    });

    it('sigue bloqueando cuando la confirmación viene de otro cliente y toca el mismo campo', () => {
      const hydrated = buildRecord({
        lastUpdated: '2026-08-30T10:00:05.000Z',
        beds: {
          R1: { bedId: 'R1', patientName: 'Paciente Uno', status: 'Estable' },
          R2: { bedId: 'R2', patientName: 'Paciente Dos', status: 'De cuidado' },
        },
        meta: { revision: 7, lastWriterClientId: 'client_de-otro-equipo' },
      } as unknown as Partial<DailyRecord>);

      expect(runGate(hydrated)).toThrow(DailyRecordFreshnessGateError);
    });
  });
});
