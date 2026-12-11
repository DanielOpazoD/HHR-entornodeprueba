import { CURRENT_SCHEMA_VERSION, LEGACY_SCHEMA_VERSION } from '@/constants/version';
import {
  classifyConflictChangedContexts,
  resolveConflictDomainContextForPath,
} from '@/services/repositories/conflictResolutionDomainPolicy';
import {
  mergePatientData,
  mergeUnknown,
} from '@/services/repositories/conflictResolutionMergeUtils';
import { decideScalarByPolicy } from '@/services/repositories/conflictResolutionPolicy';
import {
  createCopyPatientToDateCommand,
  createDeleteDayCommand,
} from '@/services/repositories/contracts/dailyRecordLifecycleCommands';
import { createDailyRecordAggregate } from '@/services/repositories/dailyRecordAggregate';
import { resolveDailyRecordReadConsistency } from '@/services/repositories/dailyRecordConsistencyPolicy';
import {
  DAILY_RECORD_DELETE_OUTBOX_POLICY,
  shouldQueueDailyRecordDeleteOutbox,
} from '@/services/repositories/dailyRecordDeletionService';
import {
  buildFieldShrinkageBlockedPartialUpdateResult,
  buildMissingBasePartialUpdateResult,
} from '@/services/repositories/dailyRecordRepositoryWriteService';
import {
  PATIENT_SYNC_OWNERSHIP_FIELDS,
  resolveDailyRecordSyncOwnership,
  SYNC_OWNERSHIP_POLICY_VERSION,
} from '@/services/repositories/dailyRecordSyncOwnershipPolicy';
import {
  buildRecoveryTaskMeta,
  resolveEffectiveChangedPaths,
  resolveRetryOrigin,
} from '@/services/repositories/dailyRecordWriteRecoveryController';
import {
  assessSchemaCompatibility,
  migrateRecordSchemaToCurrent,
} from '@/services/repositories/dataMigration';
import { validateAndSalvageRecord } from '@/services/repositories/helpers/validationHelper';
import {
  clearRepositoryPerformanceMetrics,
  getRepositoryPerformanceSummary,
  measureRepositoryOperation,
} from '@/services/repositories/repositoryPerformance';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('repositoryPerformance', () => {
  describe('repositoryPerformance', () => {
    beforeEach(() => {
      clearRepositoryPerformanceMetrics();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('records warning operations and exposes recent warning summaries', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await measureRepositoryOperation('fast-op', async () => 'ok', { thresholdMs: 9999 });
      const slowOperation = measureRepositoryOperation(
        'slow-op',
        async () => {
          await new Promise(resolve => setTimeout(resolve, 5));
          return 'ok';
        },
        { thresholdMs: 0, consoleWarningThresholdMs: 0, context: 'daily-record' }
      );
      await vi.advanceTimersByTimeAsync(5);
      await slowOperation;

      const summary = getRepositoryPerformanceSummary();
      expect(summary.totalRecorded).toBe(2);
      expect(summary.warningCount).toBe(1);
      expect(summary.slowestOperation).toBe('slow-op');
      expect(summary.latestWarningAt).toBeTruthy();
      expect(summary.recentWarningOperations[0]).toMatchObject({
        operation: 'slow-op',
        context: 'daily-record',
      });
      expect(warnSpy).toHaveBeenCalled();

      warnSpy.mockRestore();
    });

    it('keeps moderate slow operations in telemetry without warning the console', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const slowOperation = measureRepositoryOperation(
        'moderate-op',
        async () => {
          await new Promise(resolve => setTimeout(resolve, 5));
          return 'ok';
        },
        { thresholdMs: 0, consoleWarningThresholdMs: 10, context: 'daily-record' }
      );
      await vi.advanceTimersByTimeAsync(5);
      await slowOperation;

      const summary = getRepositoryPerformanceSummary();
      expect(summary.warningCount).toBe(1);
      expect(summary.recentWarningOperations[0]).toMatchObject({
        operation: 'moderate-op',
        context: 'daily-record',
      });
      expect(warnSpy).not.toHaveBeenCalled();

      warnSpy.mockRestore();
    });
  });
});

describe('repositoryPoliciesAndContracts', () => {
  const buildRecord = (overrides: Partial<DailyRecord> = {}): DailyRecord =>
    ({
      date: '2026-03-07',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-03-07T08:00:00.000Z',
      nurses: ['', ''],
      nursesDayShift: ['', ''],
      nursesNightShift: ['', ''],
      tensDayShift: ['', '', ''],
      tensNightShift: ['', '', ''],
      activeExtraBeds: [],
      ...overrides,
    }) as DailyRecord;

  describe('conflictResolutionDomainPolicy', () => {
    it('classifies handoff paths inside beds as handoff context', () => {
      expect(resolveConflictDomainContextForPath('beds.R1.handoffNoteDayShift')).toBe('handoff');
      expect(resolveConflictDomainContextForPath('beds.R1.handoffNoteNightShift')).toBe('handoff');
      expect(resolveConflictDomainContextForPath('beds.R1.medicalHandoffEntries')).toBe('handoff');
      expect(resolveConflictDomainContextForPath('beds.R1.medicalHandoffNote')).toBe('handoff');
      expect(resolveConflictDomainContextForPath('medicalHandoffBySpecialty.cirugia')).toBe(
        'handoff'
      );
    });

    it('keeps non-handoff bed paths clinical and combines mixed contexts without duplicates', () => {
      expect(resolveConflictDomainContextForPath('beds.R1.pathology')).toBe('clinical');
      expect(resolveConflictDomainContextForPath('discharges')).toBe('movements');
      expect(resolveConflictDomainContextForPath('nursesDayShift')).toBe('staffing');

      expect(
        classifyConflictChangedContexts([
          'beds.R1.handoffNoteDayShift',
          'beds.R1.pathology',
          'medicalHandoffBySpecialty.cirugia',
        ])
      ).toEqual(['handoff', 'clinical']);
    });
  });

  describe('dailyRecordAggregate', () => {
    it('exposes canonical staffing facets with legacy-compatible fallbacks', () => {
      const aggregate = createDailyRecordAggregate(
        buildRecord({
          nurses: ['Legacy A', 'Legacy B'],
          nursesDayShift: ['', ''],
          nursesNightShift: ['Noche 1', ''],
        })
      );

      expect(aggregate.staffing.nursesDay).toEqual(['Legacy A', 'Legacy B']);
      expect(aggregate.staffing.nursesNight).toEqual(['Noche 1']);
    });
  });

  describe('dailyRecordConsistencyPolicy', () => {
    it('marks local record as authoritative when it is newer than remote', () => {
      const local = buildRecord({ date: '2026-03-15', lastUpdated: '2026-03-15T10:00:00.000Z' });
      const remote = buildRecord({ date: '2026-03-15', lastUpdated: '2026-03-15T08:00:00.000Z' });

      const result = resolveDailyRecordReadConsistency({
        localRecord: local,
        remoteRecord: remote,
        selectedRecord: local,
        remoteAvailability: 'resolved',
      });

      expect(result.consistencyState).toBe('local_authoritative');
      expect(result.recoveryAction).toBe('defer_remote_sync');
      expect(result.conflictSummary?.kind).toBe('remote_stale');
    });
  });

  describe('dailyRecordDeleteOutboxPolicy', () => {
    it('codifies delete/moveToTrash as non-outbox lifecycle cleanup until offline delete is required', () => {
      expect(shouldQueueDailyRecordDeleteOutbox()).toBe(false);
      expect(DAILY_RECORD_DELETE_OUTBOX_POLICY.requiresTransactionalOutbox).toBe(false);
      expect(DAILY_RECORD_DELETE_OUTBOX_POLICY.remoteMode).toBe('best_effort_soft_delete');
      expect(DAILY_RECORD_DELETE_OUTBOX_POLICY.reviewTriggers).toContain('offline_delete_required');
    });
  });

  describe('dailyRecordLifecycleCommands contracts', () => {
    it('creates deleteDay command for valid date', () => {
      const command = createDeleteDayCommand('2026-02-19');
      expect(command.date).toBe('2026-02-19');
    });

    it('creates copyPatientToDate command for valid input', () => {
      const command = createCopyPatientToDateCommand('2026-02-18', 'R1', '2026-02-19', 'R2');
      expect(command.sourceBedId).toBe('R1');
      expect(command.targetBedId).toBe('R2');
    });

    it('rejects copyPatientToDate command with empty bed id', () => {
      expect(() => createCopyPatientToDateCommand('2026-02-18', '', '2026-02-19', 'R2')).toThrow(
        /non-empty bed id/
      );
    });
  });

  describe('dailyRecordPartialUpdateBlockingController', () => {
    it('builds the canonical blocked result when no base record can be found', () => {
      expect(buildMissingBasePartialUpdateResult('2026-05-28')).toEqual({
        date: '2026-05-28',
        savedHere: false,
        state: 'not_saved',
        reason: 'blocked',
        userSafeMessage: 'No se encontró un registro local válido para aplicar el cambio.',
        blockingError: undefined,
      });
    });

    it('builds the canonical blocked result for suspicious clinical text shrinkage', () => {
      const result = buildFieldShrinkageBlockedPartialUpdateResult('2026-05-28', [
        { path: 'beds.R1.pathology', prevLength: 100, nextLength: 25 },
        { path: 'beds.R1.medicalHandoffNote', prevLength: 80, nextLength: 10 },
      ]);

      expect(result).toMatchObject({ savedHere: false, state: 'not_saved', reason: 'blocked' });
      expect(result.blockingError?.name).toBe('DataRegressionError');
      expect(result.userSafeMessage).toContain('100 -> 25');
      expect(result.blockingError?.message).toBe(result.userSafeMessage);
    });
  });

  describe('dailyRecordSyncOwnershipPolicy', () => {
    it('classifies patient fields through a central ownership matrix', () => {
      expect(SYNC_OWNERSHIP_POLICY_VERSION).toBe('2026-05-daily-record-v2');
      expect(resolveDailyRecordSyncOwnership('beds.R1.patientName')).toBe('remoteCanonical');
      expect(resolveDailyRecordSyncOwnership('beds.R1.rut')).toBe('remoteCanonical');
      expect(resolveDailyRecordSyncOwnership('beds.R1.pathology')).toBe('remoteCanonical');
      expect(resolveDailyRecordSyncOwnership('beds.R1.specialty')).toBe('remoteCanonical');
      expect(resolveDailyRecordSyncOwnership('beds.R1.status')).toBe('remoteCanonical');
      expect(resolveDailyRecordSyncOwnership('beds.R1.upcChecklist')).toBe('remoteCanonical');
      expect(resolveDailyRecordSyncOwnership('beds.R1.bedMode')).toBe('adminRemote');
      expect(resolveDailyRecordSyncOwnership('beds.R1.location')).toBe('adminRemote');
      expect(resolveDailyRecordSyncOwnership('beds.R1.clinicalCrib')).toBe('movementInvariant');
      expect(resolveDailyRecordSyncOwnership('beds.R1.clinicalCrib.pathology')).toBe(
        'remoteCanonical'
      );
      expect(resolveDailyRecordSyncOwnership('beds.R1.clinicalCrib.admissionDate')).toBe(
        'adminRemote'
      );
      expect(resolveDailyRecordSyncOwnership('beds.R1.clinicalCrib.handoffNoteDayShift')).toBe(
        'localNarrative'
      );
      expect(resolveDailyRecordSyncOwnership('beds.R1.clinicalSyncCheckpoint')).toBe('mergeById');
      expect(resolveDailyRecordSyncOwnership('beds.R1.handoffNote')).toBe('localNarrative');
      expect(resolveDailyRecordSyncOwnership('beds.R1.medicalHandoffNote')).toBe('localNarrative');
      expect(resolveDailyRecordSyncOwnership('discharges')).toBe('mergeById');
      expect(resolveDailyRecordSyncOwnership('transfers')).toBe('mergeById');
      expect(resolveDailyRecordSyncOwnership('beds.R1.unknown')).toBe('default');
    });

    it('does not leave known patient fields without an explicit sync ownership', () => {
      expect(PATIENT_SYNC_OWNERSHIP_FIELDS.length).toBeGreaterThan(40);

      PATIENT_SYNC_OWNERSHIP_FIELDS.forEach(field => {
        expect(resolveDailyRecordSyncOwnership(`beds.R1.${field}`)).not.toBe('default');
      });
    });

    it('resolves clinicalCrib scalar conflicts by nested field ownership and preserves local object arrays in mergeUnknown', () => {
      const cribPathologyDecision = decideScalarByPolicy(
        'beds.R1.clinicalCrib.pathology',
        'DX REMOTO RN',
        'DX LOCAL RN',
        true
      );
      expect(cribPathologyDecision.winner).toBe('remote');
      expect(cribPathologyDecision.value).toBe('DX REMOTO RN');
      expect(cribPathologyDecision.reason).toBe('clinical_census_remote_priority');

      expect(resolveConflictDomainContextForPath('staffingDetailsV1.day')).toBe('staffing');

      expect(mergeUnknown([], [{ id: 'v1', recordedAt: '08:00' }], true)).toEqual([
        { id: 'v1', recordedAt: '08:00' },
      ]);

      const mergedWithoutPhantomCrib = mergePatientData(
        {
          bedId: 'R1',
          patientName: 'Paciente',
          rut: '11.111.111-1',
          admissionDate: '2026-07-01',
          clinicalCrib: undefined,
        } as DailyRecord['beds'][string],
        {
          bedId: 'R1',
          patientName: 'Paciente',
          rut: '11.111.111-1',
          admissionDate: '2026-07-01',
          clinicalCrib: undefined,
        } as DailyRecord['beds'][string],
        true
      );
      expect(mergedWithoutPhantomCrib.clinicalCrib).toBeUndefined();
    });
  });

  describe('dailyRecordWriteRecoveryController', () => {
    it('falls back to wildcard path when changed paths are empty', () => {
      expect(resolveEffectiveChangedPaths([])).toEqual(['*']);
    });

    it('resolves retry origin from effective changed paths', () => {
      expect(resolveRetryOrigin([])).toBe('full_save_retry');
      expect(resolveRetryOrigin(['beds.R1.patientName'])).toBe('partial_update_retry');
    });

    it('builds recovery task meta from changed paths and origin', () => {
      expect(buildRecoveryTaskMeta(['beds.R1.patientName'], 'partial_update_retry')).toEqual({
        contexts: ['clinical'],
        origin: 'partial_update_retry',
        syncContract: {
          changedPaths: ['beds.R1.patientName'],
        },
      });
    });
  });

  describe('schema compatibility & v0->v1 migration', () => {
    it('marks missing or negative versions as legacy bridge and migrates to current schema', () => {
      const assessment = assessSchemaCompatibility({});
      expect(assessment.disposition).toBe('legacy_bridge');
      expect(assessment.requiresMigration).toBe(true);
      expect(assessment.legacyBridgeCandidate).toBe(true);

      const migrated = migrateRecordSchemaToCurrent(buildRecord({ schemaVersion: undefined }));
      expect(migrated.record.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
      expect(migrated.plan).toEqual({
        sourceVersion: LEGACY_SCHEMA_VERSION,
        targetVersion: CURRENT_SCHEMA_VERSION,
        appliedSteps: ['v0->v1'],
        skipped: false,
        disposition: 'legacy_bridge',
      });

      const negative = migrateRecordSchemaToCurrent(buildRecord({ schemaVersion: -3 }));
      expect(negative.plan.sourceVersion).toBe(LEGACY_SCHEMA_VERSION);
      expect(negative.record.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    });

    it('marks current records as current without migrating', () => {
      const assessment = assessSchemaCompatibility({ schemaVersion: CURRENT_SCHEMA_VERSION });
      expect(assessment.disposition).toBe('current');
      expect(assessment.requiresMigration).toBe(false);
    });

    it('marks ahead-of-runtime records as forward incompatible and skips migration', () => {
      const future = buildRecord({ schemaVersion: CURRENT_SCHEMA_VERSION + 1 });
      const assessment = assessSchemaCompatibility(future);
      expect(assessment.disposition).toBe('forward_incompatible');
      expect(assessment.aheadOfRuntime).toBe(true);

      const result = migrateRecordSchemaToCurrent(future);
      expect(result.record.schemaVersion).toBe(CURRENT_SCHEMA_VERSION + 1);
      expect(result.plan.skipped).toBe(true);
      expect(result.plan.appliedSteps).toEqual([]);
    });
  });
});

describe('validationHelper', () => {
  describe('validationHelper', () => {
    it('salvages legacy nulls and malformed beds instead of throwing', () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const record = validateAndSalvageRecord(
        {
          date: '2026-03-04',
          beds: {
            R1: {
              patientName: 'Paciente Legacy',
              status: 'ESTADO_INVALIDO',
              clinicalEvents: [
                {
                  id: 'event-1',
                  name: 'Cultivo',
                  date: '2026-03-03',
                  note: null,
                  createdAt: '2026-03-03T10:00:00.000Z',
                },
              ],
            },
          },
          discharges: null,
        } as never,
        '2026-03-04'
      );

      expect(record.beds.R1.patientName).toBe('Paciente Legacy');
      expect(record.beds.R1.clinicalEvents).toEqual([
        {
          id: 'event-1',
          name: 'Cultivo',
          date: '2026-03-03',
          createdAt: '2026-03-03T10:00:00.000Z',
        },
      ]);
      expect(record.discharges).toEqual([]);
      expect(warnSpy).toHaveBeenCalled();
      expect(
        warnSpy.mock.calls.some(([message]) =>
          String(message).includes('[RepositoryValidation] Strict validation failed for 2026-03-04')
        )
      ).toBe(true);

      warnSpy.mockRestore();
    });
  });
});
