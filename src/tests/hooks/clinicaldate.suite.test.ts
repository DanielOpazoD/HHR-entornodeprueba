// @vitest-environment jsdom
import { resolveOpeningCensusDay } from '@/app-shell/bootstrap/openingCensusDay';
import {
  usePendingClinicalCribCreates,
  usePendingIntentionalClearTargets,
} from '@/features/census/hooks/usePendingBedClearIds';
import {
  getDailyRecordPatchMutationKey,
  resolvePendingClinicalCribCreateTarget,
  resolvePendingIntentionalClearTarget,
} from '@/hooks/controllers/dailyRecordPatchMutationController';
import {
  buildSystemHealthSignature,
  markSystemHealthReported,
  markSystemHealthSignature,
  readLastSystemHealthReportAt,
  readLastSystemHealthSignature,
  shouldPublishSystemHealth,
  SYSTEM_HEALTH_KEEP_ALIVE_MS,
} from '@/hooks/controllers/systemHealthReporterController';
import { useAppState } from '@/hooks/useAppState';
import { useDateNavigation } from '@/hooks/useDateNavigation';
import type { UserHealthStatus } from '@/services/admin/healthService.contracts';
import { createQueryClientTestWrapper } from '@/tests/utils/queryClientTestUtils';
import { useMutation } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('clinicalDateUrlNavigation', () => {
  const useClinicalNavigation = () => {
    const dateNav = useDateNavigation(resolveOpeningCensusDay());
    const ui = useAppState({ date: dateNav.currentDateString });
    return { dateNav, ui };
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-02-20T12:59:00.000Z'));
    window.history.replaceState({}, '', '/');
  });
  afterEach(() => vi.useRealTimers());

  it.each(['/censo', '/medical-handoff', '/nursing-handoff', '/cudyr'])(
    'keeps the selected clinical date on %s after changing days and remounting',
    path => {
      window.history.replaceState(
        { synthetic: 'keep' },
        '',
        `${path}?date=2026-02-20&scope=all#detail`
      );
      const view = renderHook(useClinicalNavigation);
      const module = view.result.current.ui.currentModule;
      expect(view.result.current.dateNav.currentDateString).toBe('2026-02-20');
      expect(new URL(window.location.href).searchParams.get('date')).toBe('2026-02-20');
      act(() => view.result.current.dateNav.navigateDays(1));
      expect(new URL(window.location.href).searchParams.get('date')).toBe('2026-02-21');
      expect(new URL(window.location.href).searchParams.get('scope')).toBe('all');
      expect(window.location.hash).toBe('#detail');
      expect(window.history.state).toEqual({ synthetic: 'keep' });
      view.unmount();
      const reopened = renderHook(useClinicalNavigation);
      expect(reopened.result.current.dateNav.currentDateString).toBe('2026-02-21');
      expect(reopened.result.current.ui.currentModule).toBe(module);
    }
  );

  it('keeps the clinical clock for a fresh landing and then records the selected date', () => {
    window.history.replaceState({}, '', '/medical-handoff');
    const view = renderHook(useClinicalNavigation);
    // 07:59 hospital time: still the previous clinical day.
    expect(view.result.current.dateNav.currentDateString).toBe('2026-02-19');
    expect(new URL(window.location.href).searchParams.get('date')).toBe('2026-02-19');
  });

  it('updates the same date across month/year boundaries and clinical module changes', () => {
    window.history.replaceState({}, '', '/medical-handoff?date=2026-12-31');
    const view = renderHook(useClinicalNavigation);
    act(() => view.result.current.dateNav.navigateDays(1));
    act(() => view.result.current.ui.setCurrentModule('NURSING_HANDOFF'));
    expect(window.location.pathname).toBe('/nursing-handoff');
    expect(new URL(window.location.href).searchParams.get('date')).toBe('2027-01-01');
    act(() => view.result.current.ui.setCurrentModule('AUDIT'));
    expect(new URL(window.location.href).searchParams.has('date')).toBe(false);
    act(() => view.result.current.ui.setCurrentModule('CENSUS'));
    expect(new URL(window.location.href).searchParams.get('date')).toBe('2027-01-01');
  });

  it('leaves embedded signature URLs intact when URL synchronization is disabled', () => {
    const original = '/admin?date=2026-02-20&scope=all&token=redacted';
    window.history.replaceState({}, '', original);
    const view = renderHook(
      ({ date }) => useAppState({ initialModule: 'MEDICAL_HANDOFF', syncUrl: false, date }),
      {
        initialProps: { date: '2026-02-20' },
      }
    );
    view.rerender({ date: '2026-02-21' });
    act(() => view.result.current.setCurrentModule('CENSUS'));
    expect(window.location.pathname + window.location.search).toBe(original);
  });
});

describe('dailyRecordPatchMutationController', () => {
  describe('dailyRecordPatchMutationController', () => {
    it('distinguishes a pending bed clear from a pending clinical-crib clear', () => {
      expect(
        resolvePendingIntentionalClearTarget({
          partial: { 'beds.R1': {} },
          options: {
            intentionalBedClear: {
              bedId: 'R1',
              confirmedLastUpdated: '2026-08-29T12:00:00.000Z',
              confirmedOccupant: { patientName: 'Paciente' },
            },
          },
        })
      ).toEqual({ bedId: 'R1', target: 'bed' });

      expect(
        resolvePendingIntentionalClearTarget({
          partial: { 'beds.R1.clinicalCrib': null },
          options: {
            intentionalBedClear: {
              bedId: 'R1',
              target: 'clinicalCrib',
              confirmedLastUpdated: '2026-08-29T12:00:00.000Z',
              confirmedOccupant: { patientName: 'RN' },
            },
          },
        })
      ).toEqual({ bedId: 'R1', target: 'clinicalCrib' });
      expect(resolvePendingIntentionalClearTarget({ 'beds.R1.status': 'Estable' })).toBeNull();
    });

    it('scopes pending markers by census date', () => {
      expect(getDailyRecordPatchMutationKey('2026-08-29')).toEqual([
        'dailyRecordPatch',
        '2026-08-29',
      ]);
    });

    it('exposes the bed only while its authority mutation is pending', async () => {
      let resolveWrite!: () => void;
      const write = new Promise<void>(resolve => {
        resolveWrite = resolve;
      });
      const { wrapper } = createQueryClientTestWrapper();
      const { result } = renderHook(
        () => {
          const mutation = useMutation<void, Error, unknown>({
            mutationKey: getDailyRecordPatchMutationKey('2026-08-29'),
            mutationFn: async () => write,
          });
          return {
            mutation,
            pendingTargets: usePendingIntentionalClearTargets('2026-08-29'),
          };
        },
        { wrapper }
      );

      act(() => {
        result.current.mutation.mutate({
          partial: { 'beds.R1': {} },
          options: {
            intentionalBedClear: {
              bedId: 'R1',
              confirmedLastUpdated: '2026-08-29T12:00:00.000Z',
              confirmedOccupant: { patientName: 'Paciente' },
            },
          },
        });
      });

      await waitFor(() => {
        expect(result.current.pendingTargets.bedIds.has('R1')).toBe(true);
        expect(result.current.pendingTargets.clinicalCribBedIds.has('R1')).toBe(false);
      });

      resolveWrite();
      await waitFor(() => {
        expect(result.current.pendingTargets.bedIds.has('R1')).toBe(false);
      });
    });

    it('exposes a clinical crib independently while its authority mutation is pending', async () => {
      let resolveWrite!: () => void;
      const write = new Promise<void>(resolve => {
        resolveWrite = resolve;
      });
      const { wrapper } = createQueryClientTestWrapper();
      const { result } = renderHook(
        () => {
          const mutation = useMutation<void, Error, unknown>({
            mutationKey: getDailyRecordPatchMutationKey('2026-08-29'),
            mutationFn: async () => write,
          });
          return {
            mutation,
            pendingTargets: usePendingIntentionalClearTargets('2026-08-29'),
          };
        },
        { wrapper }
      );

      act(() => {
        result.current.mutation.mutate({
          partial: { 'beds.R1.clinicalCrib': null },
          options: {
            intentionalBedClear: {
              bedId: 'R1',
              target: 'clinicalCrib',
              confirmedLastUpdated: '2026-08-29T12:00:00.000Z',
              confirmedOccupant: { patientName: 'RN' },
            },
          },
        });
      });

      await waitFor(() => {
        expect(result.current.pendingTargets.bedIds.has('R1')).toBe(false);
        expect(result.current.pendingTargets.clinicalCribBedIds.has('R1')).toBe(true);
      });

      resolveWrite();
      await waitFor(() => {
        expect(result.current.pendingTargets.clinicalCribBedIds.has('R1')).toBe(false);
      });
    });

    it('resolves the crib draft of a pending guarded creation and rejects other shapes', () => {
      const crib = { bedId: 'R1', bedMode: 'Cuna', identityStatus: 'provisional' };
      expect(
        resolvePendingClinicalCribCreateTarget({
          partial: { 'beds.R1.clinicalCrib': crib, 'beds.R1.hasCompanionCrib': false },
          options: {
            clinicalCribCreate: {
              bedId: 'R1',
              confirmedLastUpdated: '2026-08-29T12:00:00.000Z',
              confirmedParent: { patientName: 'Paciente' },
            },
          },
        })
      ).toEqual({ bedId: 'R1', crib });

      // Sin comando de creación, o sin borrador de cuna en el patch, no hay proyección.
      expect(
        resolvePendingClinicalCribCreateTarget({
          partial: { 'beds.R1.clinicalCrib': crib },
          options: {},
        })
      ).toBeNull();
      expect(
        resolvePendingClinicalCribCreateTarget({
          partial: { 'beds.R1.clinicalCrib': null },
          options: {
            clinicalCribCreate: {
              bedId: 'R1',
              confirmedLastUpdated: '2026-08-29T12:00:00.000Z',
              confirmedParent: { patientName: 'Paciente' },
            },
          },
        })
      ).toBeNull();
      expect(resolvePendingClinicalCribCreateTarget({ 'beds.R1.status': 'Estable' })).toBeNull();
    });

    it('exposes the crib draft only while its guarded creation is pending', async () => {
      let resolveWrite!: () => void;
      const write = new Promise<void>(resolve => {
        resolveWrite = resolve;
      });
      const { wrapper } = createQueryClientTestWrapper();
      const { result } = renderHook(
        () => {
          const mutation = useMutation<void, Error, unknown>({
            mutationKey: getDailyRecordPatchMutationKey('2026-08-29'),
            mutationFn: async () => write,
          });
          return {
            mutation,
            pendingCreates: usePendingClinicalCribCreates('2026-08-29'),
          };
        },
        { wrapper }
      );

      act(() => {
        result.current.mutation.mutate({
          partial: {
            'beds.R1.clinicalCrib': { bedId: 'R1', bedMode: 'Cuna', identityStatus: 'provisional' },
          },
          options: {
            clinicalCribCreate: {
              bedId: 'R1',
              confirmedLastUpdated: '2026-08-29T12:00:00.000Z',
              confirmedParent: { patientName: 'Paciente' },
            },
          },
        });
      });

      await waitFor(() => {
        expect(result.current.pendingCreates.get('R1')).toMatchObject({ bedMode: 'Cuna' });
      });

      resolveWrite();
      await waitFor(() => {
        expect(result.current.pendingCreates.has('R1')).toBe(false);
      });
    });
  });
});

describe('systemHealthPublicationPolicy', () => {
  const base = {
    uid: 'u1',
    email: 'a@b.cl',
    displayName: 'A',
    lastSeen: '',
    isOnline: true,
    isOutdated: false,
    pendingSyncTasks: 0,
    failedSyncTasks: 0,
    conflictSyncTasks: 0,
    retryingSyncTasks: 0,
    syncOrphanedTasks: 0,
    pendingMutations: 0,
    localErrorCount: 0,
    repositoryWarningCount: 0,
    oldestPendingAgeMs: 0,
    oldestDirectQueueAgeMs: 0,
    slowestRepositoryOperationMs: 0,
    operationalFailureCount: 0,
    recentEvents: [],
  } as unknown as UserHealthStatus;

  const publish = (signature: string, lastSignature: string | null, elapsed = 0) =>
    shouldPublishSystemHealth({
      now: 1_000_000 + elapsed,
      lastReportedAt: 1_000_000,
      signature,
      lastSignature,
      keepAliveMs: SYSTEM_HEALTH_KEEP_ALIVE_MS,
    });

  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  describe('when the health report is worth publishing', () => {
    it('publishes the first picture of a user', () => {
      expect(publish(buildSystemHealthSignature(base), null)).toBe(true);
    });

    it('stays silent while nothing operationally relevant changes', () => {
      const signature = buildSystemHealthSignature(base);
      expect(publish(signature, signature)).toBe(false);
    });

    it('ignores routine noise while the user just types', () => {
      const typing = { ...base, pendingMutations: 1 } as UserHealthStatus;
      const stillTyping = { ...base, pendingMutations: 4 } as UserHealthStatus;
      expect(buildSystemHealthSignature(typing)).toBe(buildSystemHealthSignature(stillTyping));
    });

    it.each([
      ['se pierde la conexión', { isOnline: false }],
      ['aparecen tareas sin sincronizar', { pendingSyncTasks: 1 }],
      ['falla una sincronización', { failedSyncTasks: 1 }],
      ['la versión queda desactualizada', { isOutdated: true }],
      ['aumentan los fallos operacionales', { operationalFailureCount: 1 }],
    ])('publishes when %s', (_label, change) => {
      const before = buildSystemHealthSignature(base);
      const after = buildSystemHealthSignature({ ...base, ...change } as UserHealthStatus);
      expect(after).not.toBe(before);
      expect(publish(after, before)).toBe(true);
    });

    it.each([
      ['conflictos de cola retirados', { conflictSyncTasks: 1 }],
      ['errores locales retirados', { localErrorCount: 1 }],
      ['antigüedad de cola retirada', { oldestPendingAgeMs: 60_000 }],
    ])('ignores retired signals (%s) when deciding whether to publish', (_label, change) => {
      const before = buildSystemHealthSignature(base);
      const after = buildSystemHealthSignature({ ...base, ...change } as UserHealthStatus);
      expect(after).toBe(before);
      expect(publish(after, before)).toBe(false);
    });

    it('publishes a keep-alive so a healthy session still proves it is alive', () => {
      const signature = buildSystemHealthSignature(base);
      expect(publish(signature, signature, SYSTEM_HEALTH_KEEP_ALIVE_MS - 1)).toBe(false);
      expect(publish(signature, signature, SYSTEM_HEALTH_KEEP_ALIVE_MS)).toBe(true);
    });

    it('publishes rather than staying silent when storage is unavailable', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('bloqueado');
      });
      expect(readLastSystemHealthSignature('u1')).toBeNull();
      expect(readLastSystemHealthReportAt('u1')).toBe(0);
      expect(publish('cualquiera', readLastSystemHealthSignature('u1'))).toBe(true);
    });

    it('keeps each user independent and never throws on write failures', () => {
      markSystemHealthSignature('u1', 'firma-1');
      markSystemHealthReported('u1', 123);
      expect(readLastSystemHealthSignature('u2')).toBeNull();
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('bloqueado');
      });
      expect(() => markSystemHealthSignature('u1', 'firma-2')).not.toThrow();
    });
  });
});
