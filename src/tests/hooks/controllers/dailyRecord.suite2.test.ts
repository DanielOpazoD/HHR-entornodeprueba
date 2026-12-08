import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import {
  getDailyRecordClinicalFieldLocksByBedId,
  getDailyRecordFreshnessStatus,
  markDailyRecordTabHidden,
  markDailyRecordTabVisible,
  resetDailyRecordFreshnessGateForTests,
} from '@/hooks/controllers/dailyRecordFreshnessGateController';
import {
  rebaseLocalProjectionOntoNewerRecord,
  shouldPublishAuthoritativeConflictRecord,
  shouldRollbackOptimisticDailyRecord,
} from '@/hooks/controllers/dailyRecordLocalProjectionController';
import { persistDailyRecordSaveMutation } from '@/hooks/controllers/dailyRecordMutationFreshnessController';
import {
  applyPendingExplicitCensusPatch,
  clearPendingDailyRecordPatchesForTests,
  PENDING_DAILY_RECORD_PATCH_STORAGE_KEY,
  registerPendingDailyRecordPatch,
  releaseConfirmedPendingDailyRecordPatches,
} from '@/hooks/controllers/dailyRecordPendingPatchController';
import {
  createDailyRecordSubscription,
  getDailyRecordQueryKey,
} from '@/hooks/controllers/dailyRecordQueryController';
import * as remoteConfirmation from '@/hooks/controllers/dailyRecordRemoteConfirmationController';
import { createDailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import type { DailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { resetSyncMutationIdentityForTests } from '@/services/storage/sync/syncMutationIdentity';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createMockDailyRecordRepositoryPort } from '@/tests/factories/dailyRecordPortMocks';
import { PatientStatus } from '@/types/domain/patientClassification';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('dailyRecordLocalProjectionController', () => {
  describe('dailyRecordLocalProjectionController', () => {
    it('keeps newer remote clinical data while restoring pending local fields', () => {
      const date = '2026-08-29';
      const buildRecord = (
        lastUpdated: string,
        pathology: string,
        specialty: string,
        devices: string[]
      ) =>
        DataFactory.createMockDailyRecord(date, {
          lastUpdated,
          beds: {
            R1: DataFactory.createMockPatient('R1', {
              clinicalEpisodeId: 'parent-episode',
              pathology,
              specialty: specialty as never,
              clinicalCrib: DataFactory.createMockPatient('R1', {
                bedMode: 'Cuna',
                clinicalEpisodeId: 'crib-episode',
                patientName: 'RN confirmado',
                devices,
              }),
            }),
          },
        });
      const confirmed = buildRecord(
        '2026-08-29T10:00:00.000Z',
        'Diagnóstico remoto anterior',
        'Medicina',
        ['VVP']
      );
      const projection = buildRecord(
        '2099-01-01T00:00:00.000Z',
        'Diagnóstico local pendiente',
        'Medicina',
        ['VVP']
      );
      const newer = buildRecord('2026-08-29T10:01:00.000Z', 'Diagnóstico remoto nuevo', 'Cirugía', [
        'CVC',
      ]);

      const result = rebaseLocalProjectionOntoNewerRecord(confirmed, projection, newer);

      expect(result.lastUpdated).toBe(newer.lastUpdated);
      expect(result.beds.R1.pathology).toBe('Diagnóstico local pendiente');
      expect(result.beds.R1.specialty).toBe(newer.beds.R1.specialty);
      expect(result.beds.R1.clinicalCrib?.devices).toEqual(['CVC']);
    });

    it('keeps a newer event and a pending edit when only event property order differs', () => {
      const day = DataFactory.createMockDailyRecord('2026-08-29');
      const event = { id: 'A', name: 'A', date: day.date, createdAt: day.date + 'T07:00:00Z' };
      const { id, ...details } = event;
      const confirmed = DataFactory.createMockPatient('R1', {
        clinicalEpisodeId: 'episode-a',
        clinicalEvents: [event],
      });
      const withBed = (bed: typeof confirmed) => ({ ...day, beds: { ...day.beds, R1: bed } });
      const newerEvents = [event, { ...event, id: 'B' }];
      const result = rebaseLocalProjectionOntoNewerRecord(
        withBed(confirmed),
        withBed({ ...confirmed, pathology: 'Edición local', clinicalEvents: [{ ...details, id }] }),
        withBed({ ...confirmed, clinicalEvents: newerEvents })
      );
      expect(result.beds.R1.clinicalEvents).toEqual(newerEvents);
      expect(result.beds.R1.pathology).toBe('Edición local');
    });

    it('does not roll an optimistic mutation back over a different realtime revision', () => {
      const optimistic = DataFactory.createMockDailyRecord('2026-08-29', {
        lastUpdated: '2026-08-29T10:00:00.000Z',
      });
      const newerRealtime = DataFactory.createMockDailyRecord('2026-08-29', {
        lastUpdated: '2026-08-29T10:01:00.000Z',
      });

      expect(shouldRollbackOptimisticDailyRecord(optimistic, optimistic)).toBe(true);
      expect(shouldRollbackOptimisticDailyRecord(newerRealtime, optimistic)).toBe(false);
    });

    it('does not project fields from an old occupant onto a replacement patient', () => {
      const date = '2026-08-29';
      const confirmed = DataFactory.createMockDailyRecord(date, {
        beds: {
          R1: DataFactory.createMockPatient('R1', {
            clinicalEpisodeId: 'patient-a',
            pathology: 'Dato remoto de A',
          }),
        },
      });
      const projection = DataFactory.createMockDailyRecord(date, {
        beds: {
          R1: DataFactory.createMockPatient('R1', {
            clinicalEpisodeId: 'patient-a',
            pathology: 'Dato local pendiente de A',
          }),
        },
      });
      const replacement = DataFactory.createMockDailyRecord(date, {
        lastUpdated: '2026-08-29T10:01:00.000Z',
        beds: {
          R1: DataFactory.createMockPatient('R1', {
            clinicalEpisodeId: 'patient-b',
            pathology: 'Dato vigente de B',
          }),
        },
      });

      const result = rebaseLocalProjectionOntoNewerRecord(confirmed, projection, replacement);

      expect(result.beds.R1.clinicalEpisodeId).toBe('patient-b');
      expect(result.beds.R1.pathology).toBe('Dato vigente de B');
    });

    it('does not project fields from an old crib episode onto its replacement', () => {
      const date = '2026-08-29';
      const buildRecord = (cribEpisode: string, pathology: string, lastUpdated?: string) =>
        DataFactory.createMockDailyRecord(date, {
          ...(lastUpdated ? { lastUpdated } : {}),
          beds: {
            R1: DataFactory.createMockPatient('R1', {
              clinicalEpisodeId: 'same-parent',
              clinicalCrib: DataFactory.createMockPatient('R1', {
                bedMode: 'Cuna',
                clinicalEpisodeId: cribEpisode,
                pathology,
              }),
            }),
          },
        });
      const confirmed = buildRecord('crib-a', 'Dato remoto de A');
      const projection = buildRecord('crib-a', 'Dato local pendiente de A');
      const replacement = buildRecord('crib-b', 'Dato vigente de B', '2026-08-29T10:01:00.000Z');

      const result = rebaseLocalProjectionOntoNewerRecord(confirmed, projection, replacement);

      expect(result.beds.R1.clinicalCrib?.clinicalEpisodeId).toBe('crib-b');
      expect(result.beds.R1.clinicalCrib?.pathology).toBe('Dato vigente de B');
    });

    it('requires matching admission anchors for identity-less provisional episodes', () => {
      const date = '2026-08-29';
      const buildAnonymousRecord = (admissionDate: string, pathology: string) =>
        DataFactory.createMockDailyRecord(date, {
          beds: {
            R1: DataFactory.createMockPatient('R1', {
              clinicalEpisodeId: undefined,
              patientName: '',
              rut: '',
              firstSeenDate: undefined,
              admissionDate,
              pathology,
            }),
          },
        });
      const confirmed = buildAnonymousRecord('2026-08-28', 'Dato remoto anterior');
      const projection = buildAnonymousRecord('2026-08-28', 'Dato local pendiente');
      const replacement = buildAnonymousRecord('2026-08-29', 'Dato vigente nuevo');

      const result = rebaseLocalProjectionOntoNewerRecord(confirmed, projection, replacement);

      expect(result.beds.R1.admissionDate).toBe('2026-08-29');
      expect(result.beds.R1.pathology).toBe('Dato vigente nuevo');
    });

    it('does not replace a newer realtime cache with an older conflict preflight read', () => {
      const optimistic = DataFactory.createMockDailyRecord('2026-08-29', {
        lastUpdated: '2099-01-01T00:00:00.000Z',
      });
      const authoritative = DataFactory.createMockDailyRecord('2026-08-29', {
        lastUpdated: '2026-08-29T10:01:00.000Z',
      });
      const newerRealtime = DataFactory.createMockDailyRecord('2026-08-29', {
        lastUpdated: '2026-08-29T10:02:00.000Z',
      });

      expect(shouldPublishAuthoritativeConflictRecord(optimistic, optimistic, authoritative)).toBe(
        true
      );
      expect(
        shouldPublishAuthoritativeConflictRecord(newerRealtime, optimistic, authoritative)
      ).toBe(false);
    });
  });
});

describe('dailyRecordMutationFreshnessController', () => {
  const record = DataFactory.createMockDailyRecord('2026-08-07', {
    lastUpdated: '2026-08-08T01:00:00.000Z',
  });

  it.each([false, true])(
    'keeps the original base and carries the save result (structural guard: %s)',
    async structural => {
      const baseRecord = { ...record, lastUpdated: '2026-08-07T23:00:00.000Z' };
      const confirmedRecord = { ...record, lastUpdated: '2026-08-08T01:00:01.000Z' };
      const result = structural
        ? ({
            date: record.date,
            savedHere: true,
            state: 'confirmed',
            localCopy: 'current',
            confirmedRecord,
          } as const)
        : ({ date: record.date, savedHere: true, state: 'local', cause: 'stored' } as const);
      const save = vi.fn<DailyRecordRepositoryPort['save']>().mockResolvedValue(result);
      const repository = createMockDailyRecordRepositoryPort({ save });
      const options = {
        authoringSession: captureAuthoringSession(),
        baseRecord,
        ...(structural ? { requireConfirmedRecord: true, rayenStructuralWriteGuard: true } : {}),
      };

      const receipt = await persistDailyRecordSaveMutation(repository, {
        ...options,
        record,
        expectedLastUpdated: baseRecord.lastUpdated,
      });

      expect(save).toHaveBeenCalledExactlyOnceWith(record, baseRecord.lastUpdated, options);
      expect(receipt).toEqual({ record: structural ? confirmedRecord : record, result });
    }
  );
});

describe('dailyRecordPendingPatchController', () => {
  const FIXED_PENDING_PATCH_CREATED_AT = 4102444740000;
  const FIXED_PENDING_PATCH_EXPIRES_AT = FIXED_PENDING_PATCH_CREATED_AT + 60_000;

  describe('dailyRecordPendingPatchController', () => {
    afterEach(() => {
      clearPendingDailyRecordPatchesForTests();
      resetSyncMutationIdentityForTests();
    });

    it('keeps a pending clinical status patch while the remote snapshot has not confirmed it', () => {
      const previousRecord = DataFactory.createMockDailyRecord('2025-01-08');
      previousRecord.beds.R1.clinicalEpisodeId = undefined;
      previousRecord.beds.R1.rut = '11.111.111-1';
      previousRecord.beds.R1.admissionDate = '2025-01-08';
      previousRecord.beds.R1.admissionTime = '08:00';
      previousRecord.beds.R1.status = PatientStatus.GRAVE;

      const incomingRecord = DataFactory.createMockDailyRecord('2025-01-08');
      incomingRecord.beds.R1.clinicalEpisodeId = 'ep-r1-from-firestore';
      incomingRecord.beds.R1.rut = '11.111.111-1';
      incomingRecord.beds.R1.admissionDate = '2025-01-08';
      incomingRecord.beds.R1.admissionTime = '08:00';
      incomingRecord.beds.R1.status = PatientStatus.EMPTY;

      registerPendingDailyRecordPatch('2025-01-08', {
        'beds.R1.status': PatientStatus.GRAVE,
      });

      releaseConfirmedPendingDailyRecordPatches('2025-01-08', incomingRecord, previousRecord);
      const resolved = applyPendingExplicitCensusPatch(
        '2025-01-08',
        incomingRecord,
        previousRecord
      );

      expect(resolved.beds.R1.status).toBe(PatientStatus.GRAVE);
    });

    it('releases a pending clinical status patch once the remote snapshot confirms the value', () => {
      const previousRecord = DataFactory.createMockDailyRecord('2025-01-08');
      previousRecord.beds.R1.clinicalEpisodeId = undefined;
      previousRecord.beds.R1.rut = '11.111.111-1';
      previousRecord.beds.R1.admissionDate = '2025-01-08';
      previousRecord.beds.R1.admissionTime = '08:00';
      previousRecord.beds.R1.status = PatientStatus.GRAVE;

      const confirmedRecord = DataFactory.createMockDailyRecord('2025-01-08');
      confirmedRecord.beds.R1.clinicalEpisodeId = 'ep-r1-from-firestore';
      confirmedRecord.beds.R1.rut = '11.111.111-1';
      confirmedRecord.beds.R1.admissionDate = '2025-01-08';
      confirmedRecord.beds.R1.admissionTime = '08:00';
      confirmedRecord.beds.R1.status = PatientStatus.GRAVE;

      const laterIncomingRecord = {
        ...confirmedRecord,
        beds: {
          ...confirmedRecord.beds,
          R1: {
            ...confirmedRecord.beds.R1,
            status: PatientStatus.EMPTY,
          },
        },
      };

      registerPendingDailyRecordPatch('2025-01-08', {
        'beds.R1.status': PatientStatus.GRAVE,
      });

      releaseConfirmedPendingDailyRecordPatches('2025-01-08', confirmedRecord, previousRecord);
      const resolved = applyPendingExplicitCensusPatch(
        '2025-01-08',
        laterIncomingRecord,
        confirmedRecord
      );

      expect(resolved.beds.R1.status).toBe(PatientStatus.EMPTY);
    });

    it('retargets a pending clinical status patch when the same episode moved to another bed', () => {
      const previousRecord = DataFactory.createMockDailyRecord('2025-01-08');
      previousRecord.beds.R1.clinicalEpisodeId = 'ep-r1-active';
      previousRecord.beds.R1.rut = '11.111.111-1';
      previousRecord.beds.R1.admissionDate = '2025-01-08';
      previousRecord.beds.R1.admissionTime = '08:00';
      previousRecord.beds.R1.status = PatientStatus.GRAVE;

      const movedRecord = DataFactory.createMockDailyRecord('2025-01-08');
      movedRecord.beds.R1.clinicalEpisodeId = undefined;
      movedRecord.beds.R1.rut = '';
      movedRecord.beds.R1.admissionDate = '';
      movedRecord.beds.R1.admissionTime = '';
      movedRecord.beds.R1.status = PatientStatus.EMPTY;
      movedRecord.beds.R2.clinicalEpisodeId = 'ep-r1-active';
      movedRecord.beds.R2.rut = '11.111.111-1';
      movedRecord.beds.R2.admissionDate = '2025-01-08';
      movedRecord.beds.R2.admissionTime = '08:00';
      movedRecord.beds.R2.status = PatientStatus.ESTABLE;

      registerPendingDailyRecordPatch('2025-01-08', {
        'beds.R1.status': PatientStatus.GRAVE,
      });

      releaseConfirmedPendingDailyRecordPatches('2025-01-08', movedRecord, previousRecord);
      const resolved = applyPendingExplicitCensusPatch('2025-01-08', movedRecord, previousRecord);

      expect(resolved.beds.R1.status).toBe(PatientStatus.EMPTY);
      expect(resolved.beds.R2.status).toBe(PatientStatus.GRAVE);
    });

    it('hydrates pending census patches from persisted storage for another tab or reload', () => {
      const previousRecord = DataFactory.createMockDailyRecord('2025-01-08');
      previousRecord.beds.R1.clinicalEpisodeId = undefined;
      previousRecord.beds.R1.rut = '11.111.111-1';
      previousRecord.beds.R1.admissionDate = '2025-01-08';
      previousRecord.beds.R1.admissionTime = '08:00';
      previousRecord.beds.R1.status = PatientStatus.GRAVE;

      const incomingRecord = DataFactory.createMockDailyRecord('2025-01-08');
      incomingRecord.beds.R1.clinicalEpisodeId = 'ep-r1-from-firestore';
      incomingRecord.beds.R1.rut = '11.111.111-1';
      incomingRecord.beds.R1.admissionDate = '2025-01-08';
      incomingRecord.beds.R1.admissionTime = '08:00';
      incomingRecord.beds.R1.status = PatientStatus.EMPTY;

      localStorage.setItem(
        PENDING_DAILY_RECORD_PATCH_STORAGE_KEY,
        JSON.stringify({
          '2025-01-08': [
            {
              id: 'persisted-patch-1',
              mutationId: 'mutation-persisted-1',
              clientId: 'client-persisted',
              tabId: 'tab-other',
              createdAt: FIXED_PENDING_PATCH_CREATED_AT,
              expiresAt: FIXED_PENDING_PATCH_EXPIRES_AT,
              patch: {
                'beds.R1.status': PatientStatus.GRAVE,
              },
            },
          ],
        })
      );

      const resolved = applyPendingExplicitCensusPatch(
        '2025-01-08',
        incomingRecord,
        previousRecord
      );

      expect(resolved.beds.R1.status).toBe(PatientStatus.GRAVE);
    });

    it('removes a persisted pending patch once the remote snapshot confirms it', () => {
      const previousRecord = DataFactory.createMockDailyRecord('2025-01-08');
      previousRecord.beds.R1.clinicalEpisodeId = undefined;
      previousRecord.beds.R1.rut = '11.111.111-1';
      previousRecord.beds.R1.admissionDate = '2025-01-08';
      previousRecord.beds.R1.admissionTime = '08:00';
      previousRecord.beds.R1.status = PatientStatus.GRAVE;

      const confirmedRecord = DataFactory.createMockDailyRecord('2025-01-08');
      confirmedRecord.beds.R1.clinicalEpisodeId = 'ep-r1-from-firestore';
      confirmedRecord.beds.R1.rut = '11.111.111-1';
      confirmedRecord.beds.R1.admissionDate = '2025-01-08';
      confirmedRecord.beds.R1.admissionTime = '08:00';
      confirmedRecord.beds.R1.status = PatientStatus.GRAVE;

      registerPendingDailyRecordPatch('2025-01-08', {
        'beds.R1.status': PatientStatus.GRAVE,
      });

      expect(localStorage.getItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY)).toContain(
        'beds.R1.status'
      );

      releaseConfirmedPendingDailyRecordPatches('2025-01-08', confirmedRecord, previousRecord);

      expect(localStorage.getItem(PENDING_DAILY_RECORD_PATCH_STORAGE_KEY)).toBeNull();
    });

    it('does not write synchronously to localStorage during steady-state reads', () => {
      const record = DataFactory.createMockDailyRecord('2025-01-09');
      const setItemSpy = vi.spyOn(localStorage, 'setItem');
      const removeItemSpy = vi.spyOn(localStorage, 'removeItem');

      try {
        setItemSpy.mockClear();
        removeItemSpy.mockClear();
        applyPendingExplicitCensusPatch('2025-01-09', record, record);
        expect(setItemSpy).not.toHaveBeenCalled();
        expect(removeItemSpy).not.toHaveBeenCalled();

        registerPendingDailyRecordPatch('2025-01-09', {
          'beds.R1.status': PatientStatus.GRAVE,
        });
        setItemSpy.mockClear();
        removeItemSpy.mockClear();

        applyPendingExplicitCensusPatch('2025-01-09', record, record);
        expect(setItemSpy).not.toHaveBeenCalled();
        expect(removeItemSpy).not.toHaveBeenCalled();
      } finally {
        setItemSpy.mockRestore();
        removeItemSpy.mockRestore();
      }
    });
  });
});

describe('dailyRecordQuerySubscriptionFreshnessController', () => {
  describe('dailyRecordQueryController subscription freshness', () => {
    afterEach(() => {
      resetDailyRecordFreshnessGateForTests();
      vi.restoreAllMocks();
    });

    it('confirms freshness when a non-pending snapshot selects the local record', () => {
      const confirmation = vi.spyOn(remoteConfirmation, 'applyDailyRecordRemoteConfirmation');
      const queryClient = new QueryClient();
      const record = DataFactory.createMockDailyRecord('2025-01-08');
      let emit: ((result: DailyRecordReadResult) => void) | undefined;
      const subscribeDetailed = vi.fn((_date, callback) => {
        emit = callback;
        return vi.fn();
      });

      markDailyRecordTabHidden(0);
      markDailyRecordTabVisible(6 * 60 * 1000);
      expect(getDailyRecordFreshnessStatus('2025-01-08')).toBe('stale_due_to_inactivity');

      createDailyRecordSubscription(
        { getForDateWithMeta: vi.fn(), subscribeDetailed },
        '2025-01-08',
        queryClient
      );

      emit?.(
        createDailyRecordReadResult('2025-01-08', record, 'firestore', {
          serverConfirmed: true,
          sourceOfTruth: 'local',
        })
      );

      expect(getDailyRecordFreshnessStatus('2025-01-08')).toBe('fresh_remote_confirmed');
      expect(confirmation).toHaveBeenCalledWith(expect.anything(), { source: 'subscription' });
    });

    it('keeps clinical field locks when a realtime subscription hydrates newer remote data', () => {
      const queryClient = new QueryClient();
      const previousRecord = DataFactory.createMockDailyRecord('2025-01-08');
      previousRecord.lastUpdated = '2025-01-08T10:00:00.000Z';
      previousRecord.beds.R1.pathology = 'Diagnostico local antiguo';

      const remoteRecord = {
        ...previousRecord,
        lastUpdated: '2025-01-08T10:10:00.000Z',
        beds: {
          ...previousRecord.beds,
          R1: {
            ...previousRecord.beds.R1,
            pathology: 'Diagnostico remoto vigente',
          },
        },
      };

      queryClient.setQueryData(getDailyRecordQueryKey('2025-01-08'), {
        record: previousRecord,
        runtime: {
          date: '2025-01-08',
          availabilityState: 'resolved',
          consistencyState: 'local_only',
          sourceOfTruth: 'local',
          retryability: 'not_applicable',
          recoveryAction: 'none',
          conflictSummary: null,
          observabilityTags: ['daily_record', 'read'],
          repairApplied: false,
        },
      });

      let emit: ((result: DailyRecordReadResult) => void) | undefined;
      const subscribeDetailed = vi.fn((_date, callback) => {
        emit = callback;
        return vi.fn();
      });

      markDailyRecordTabHidden(0);
      markDailyRecordTabVisible(6 * 60 * 1000);

      createDailyRecordSubscription(
        { getForDateWithMeta: vi.fn(), subscribeDetailed },
        '2025-01-08',
        queryClient
      );

      emit?.(
        createDailyRecordReadResult('2025-01-08', remoteRecord, 'firestore', {
          serverConfirmed: true,
          conflictSummary: {
            kind: 'hydrated_from_remote',
            sourceOfTruth: 'remote',
            localTimestamp: previousRecord.lastUpdated,
            remoteTimestamp: remoteRecord.lastUpdated,
          },
        })
      );

      expect(getDailyRecordFreshnessStatus('2025-01-08')).toBe('fresh_remote_confirmed');
      expect(getDailyRecordClinicalFieldLocksByBedId('2025-01-08')?.R1?.diagnosis).toBe(true);
    });
  });
});
