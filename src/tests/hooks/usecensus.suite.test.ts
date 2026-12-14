// @vitest-environment jsdom
import { resolveOpeningCensusDay } from '@/app-shell/bootstrap/openingCensusDay';
import { useExamRequestOrders } from '@/features/census/components/exam-request/useExamRequestOrders';
import type { ExamRequestCandidate } from '@/features/census/components/exam-request/useExamRequestOrders';
import { useCensusEmailRecipientRuntimeState } from '@/features/census/email/hooks/useCensusEmailRecipientLists';
import {
  useDailyRecordWriteStatus,
  useIsDailyRecordSyncCommit,
} from '@/features/census/hooks/useDailyRecordWriteStatus';
import { useDailyRecordCopyActions } from '@/hooks/useDailyRecordCopyActions';
import { useDateNavigation } from '@/hooks/useDateNavigation';
import { runExclusiveDailyRecordWrite } from '@/services/repositories/dailyRecordWriteCoordinator';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('useCensusEmailRecipientRuntimeState', () => {
  const remoteList = {
    id: 'census-default',
    name: 'Censo',
    description: 'Lista institucional',
    recipients: ['remote@example.com'],
    scope: 'global' as const,
    updatedAt: '2026-04-27T00:00:00.000Z',
    updatedByUid: null,
    updatedByEmail: null,
  };

  describe('useCensusEmailRecipientRuntimeState', () => {
    it('applies full runtime state and derives metadata for effects', () => {
      const { result } = renderHook(() => useCensusEmailRecipientRuntimeState());

      act(() => {
        result.current.applyRecipientRuntimeState({
          recipientLists: [remoteList],
          recipients: remoteList.recipients,
          recipientsSource: 'firebase',
          activeRecipientListId: remoteList.id,
          recipientsSyncError: null,
          lastRemoteRecipients: remoteList.recipients,
        });
      });

      expect(result.current.recipientLists).toEqual([remoteList]);
      expect(result.current.recipients).toEqual(['remote@example.com']);
      expect(result.current.recipientsSource).toBe('firebase');
      expect(result.current).toMatchObject({
        recipientsReady: true,
        activeRecipientListId: 'census-default',
        lastRemoteRecipients: ['remote@example.com'],
      });
    });

    it('keeps the newer selection on a late rename and reuses confirmed edits', () => {
      const { result } = renderHook(() => useCensusEmailRecipientRuntimeState());
      const night = { ...remoteList, id: 'night', recipients: ['night@example.test'] };
      const submitted = {
        recipientLists: [remoteList, night],
        recipients: remoteList.recipients,
        recipientsSource: 'firebase' as const,
        activeRecipientListId: remoteList.id,
        recipientsSyncError: null,
        lastRemoteRecipients: remoteList.recipients,
      };
      act(() => result.current.applyRecipientRuntimeState(submitted));
      const finishRename = result.current.applyRecipientMutation;
      act(() =>
        result.current.applyRecipientRuntimeState({
          ...submitted,
          activeRecipientListId: night.id,
          recipients: night.recipients,
          lastRemoteRecipients: night.recipients,
        })
      );
      act(() =>
        finishRename({
          ...submitted,
          recipientLists: [{ ...remoteList, name: 'Diurno' }, night],
        })
      );
      expect(result.current.activeRecipientListId).toBe(night.id);
      expect(result.current.recipients).toEqual(night.recipients);
      expect(result.current.recipientLists[0].name).toBe('Diurno');
      const confirmed = ['updated@example.test'];
      act(() => {
        result.current.setRecipients(confirmed);
        result.current.applyRecipientSyncState({
          recipientsSource: 'firebase',
          recipientsSyncError: null,
          lastRemoteRecipients: confirmed,
        });
      });
      expect(result.current.recipientLists[1].recipients).toEqual(confirmed);
      expect(result.current.recipientLists[0].recipients).toEqual(remoteList.recipients);
    });

    it('applies deferred sync metadata without losing the active list id', () => {
      const { result } = renderHook(() => useCensusEmailRecipientRuntimeState());

      act(() => {
        result.current.applyRecipientRuntimeState({
          recipientLists: [
            remoteList,
            { ...remoteList, id: 'custom', recipients: ['custom@example.test'] },
          ],
          recipients: remoteList.recipients,
          recipientsSource: 'firebase',
          activeRecipientListId: remoteList.id,
          recipientsSyncError: null,
          lastRemoteRecipients: remoteList.recipients,
        });
        result.current.setActiveRecipientListId('custom', false);
      });
      expect(result.current.activeRecipientListId).toBe(remoteList.id);
      act(() => result.current.setActiveRecipientListId('deleted'));
      expect(result.current.activeRecipientListId).toBe(remoteList.id);
      expect(result.current.recipients).toEqual(remoteList.recipients);

      act(() => result.current.setActiveRecipientListId('custom'));
      expect(result.current.recipients).toEqual(['custom@example.test']);
      act(() => {
        result.current.applyRecipientSyncState({
          recipientsSource: 'firebase',
          recipientsSyncError: null,
          lastRemoteRecipients: ['synced@example.com'],
        });
      });

      expect(result.current.recipientsSource).toBe('firebase');
      expect(result.current.recipientsSyncError).toBeNull();
      expect(result.current).toMatchObject({
        activeRecipientListId: 'custom',
        lastRemoteRecipients: ['synced@example.com'],
      });

      act(() => {
        result.current.applyRecipientSyncState({
          recipientsSource: null,
          recipientsSyncError: 'sync failed',
          lastRemoteRecipients: null,
        });
      });
      expect(result.current).toMatchObject({
        activeRecipientListId: 'custom',
        recipientsSource: 'firebase',
        lastRemoteRecipients: ['synced@example.com'],
        recipientsSyncError: 'sync failed',
      });
    });
  });
});

describe('useDailyRecordCopyActions', () => {
  const dayWith = (date: string, patientName: string): DailyRecord =>
    DataFactory.createMockDailyRecord(date, {
      beds: { R1: DataFactory.createMockPatient('R1', { patientName }) },
    });

  it('keeps one copy action across edits and copies from the day shown at click time', async () => {
    const dailyRecord = {
      copyPatientToDateDetailed: vi.fn(async () => ({
        sourceDate: '2026-05-18',
        targetDate: '2026-05-19',
        sourceBedId: 'R1',
        targetBedId: 'R1',
        outcome: 'clean' as const,
        sourceCompatibilityIntensity: 'none' as const,
        sourceMigrationRulesApplied: [],
      })),
    };
    const refresh = vi.fn();
    const warning = vi.fn();
    const { result, rerender } = renderHook(
      ({ record }: { record: DailyRecord | null }) =>
        useDailyRecordCopyActions({ record, refresh, dailyRecord, warning }),
      { initialProps: { record: dayWith('2026-05-17', 'PACIENTE SINTETICO A') } }
    );
    const copyAction = result.current;

    rerender({ record: dayWith('2026-05-17', 'PACIENTE SINTETICO B') });
    expect(result.current).toBe(copyAction);

    rerender({ record: dayWith('2026-05-18', 'PACIENTE SINTETICO C') });
    await act(() => copyAction('R1', '2026-05-19'));
    expect(dailyRecord.copyPatientToDateDetailed).toHaveBeenCalledWith(
      '2026-05-18',
      'R1',
      '2026-05-19',
      'R1'
    );

    rerender({ record: dayWith('2026-05-18', '') });
    await act(() => copyAction('R1', '2026-05-19'));
    expect(dailyRecord.copyPatientToDateDetailed).toHaveBeenCalledTimes(1);
  });
});

describe('useDailyRecordWriteStatus', () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>(done => {
      resolve = done;
    });
    return { promise, resolve };
  };

  describe('useDailyRecordWriteStatus', () => {
    it.each(['clinical_sync', 'structural_sync'] as const)(
      'pauses only the acquired %s turn, then releases after failure',
      async kind => {
        const date = `hook-${kind}`;
        const ordinaryGate = deferred();
        const syncGate = deferred();
        const view = renderHook(() => useDailyRecordWriteStatus(date));
        let ordinary!: Promise<void>;
        let sync!: Promise<unknown>;
        try {
          await act(async () => {
            ordinary = runExclusiveDailyRecordWrite(date, () => ordinaryGate.promise);
          });
          expect(view.result.current).toEqual({
            pendingCount: 1,
            activeKind: 'ordinary',
            isSyncCommit: false,
          });
          await act(async () => {
            sync = runExclusiveDailyRecordWrite(
              date,
              async () => {
                await syncGate.promise;
                throw new Error('Rejected sync');
              },
              { kind }
            ).catch(error => error);
          });
          expect(view.result.current).toEqual({
            pendingCount: 2,
            activeKind: 'ordinary',
            isSyncCommit: false,
          });
          await act(async () => {
            ordinaryGate.resolve();
            await ordinary;
          });
          expect(view.result.current).toEqual({
            pendingCount: 1,
            activeKind: kind,
            isSyncCommit: true,
          });
          await act(async () => {
            syncGate.resolve();
            await sync;
          });
          expect(view.result.current).toEqual({
            pendingCount: 0,
            activeKind: null,
            isSyncCommit: false,
          });
        } finally {
          ordinaryGate.resolve();
          syncGate.resolve();
          await Promise.all([ordinary, sync]);
          view.unmount();
        }
      }
    );

    it('subscribes to the selected date and leaves other dates independent', async () => {
      const gate = deferred();
      const view = renderHook(({ date }) => useDailyRecordWriteStatus(date), {
        initialProps: { date: 'hook-selected-date' },
      });
      let write!: Promise<void>;
      try {
        await act(async () => {
          write = runExclusiveDailyRecordWrite('hook-other-date', () => gate.promise, {
            kind: 'clinical_sync',
          });
        });
        expect(view.result.current.isSyncCommit).toBe(false);
        view.rerender({ date: 'hook-other-date' });
        expect(view.result.current.isSyncCommit).toBe(true);
        view.rerender({ date: 'hook-selected-date' });
        await act(async () => {
          gate.resolve();
          await write;
        });
        expect(view.result.current).toEqual({
          pendingCount: 0,
          activeKind: null,
          isSyncCommit: false,
        });
      } finally {
        gate.resolve();
        await write;
        view.unmount();
      }
    });

    it('useIsDailyRecordSyncCommit skips re-renders during ordinary bed edits', async () => {
      const date = 'hook-ordinary-isolation';
      const ordinaryGate = deferred();
      const syncGate = deferred();
      let renders = 0;
      const view = renderHook(() => {
        renders += 1;
        return useIsDailyRecordSyncCommit(date);
      });
      let ordinary!: Promise<void>;
      let sync!: Promise<void>;
      try {
        expect(renders).toBe(1);
        expect(view.result.current).toBe(false);

        await act(async () => {
          ordinary = runExclusiveDailyRecordWrite(date, () => ordinaryGate.promise);
        });
        await act(async () => {
          ordinaryGate.resolve();
          await ordinary;
        });
        expect(renders).toBe(1);
        expect(view.result.current).toBe(false);

        await act(async () => {
          sync = runExclusiveDailyRecordWrite(date, () => syncGate.promise, {
            kind: 'clinical_sync',
          });
        });
        expect(view.result.current).toBe(true);
        await act(async () => {
          syncGate.resolve();
          await sync;
        });
        expect(view.result.current).toBe(false);
      } finally {
        ordinaryGate.resolve();
        syncGate.resolve();
        await Promise.all([ordinary, sync]);
        view.unmount();
      }
    });
  });
});

describe('useDateNavigation', () => {
  describe('useDateNavigation', () => {
    beforeEach(() => {
      vi.clearAllMocks();
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-02-20T09:00:00.000Z'));
      window.history.replaceState({}, '', '/');
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    describe('Initial State', () => {
      it('lands on the previous calendar day before the shift rollover (night shift)', () => {
        // 07:59 in Rapa Nui, before the 08:00 day-shift start: the clinical "today"
        // is still 2026-02-19, regardless of the machine running the test.
        vi.setSystemTime(new Date('2026-02-20T12:59:00.000Z'));

        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        expect(result.current.currentDateString).toBe('2026-02-19');
      });

      it('lands on the current calendar day after the shift rollover (day shift)', () => {
        // 09:30 in Rapa Nui, after the rollover: clinical "today" is 2026-02-20.
        vi.setSystemTime(new Date('2026-02-20T14:30:00.000Z'));

        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        expect(result.current.currentDateString).toBe('2026-02-20');
      });

      it('should initialize from the date query string when present', () => {
        window.history.replaceState({}, '', '/?date=2026-03-14');

        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        expect(result.current.selectedYear).toBe(2026);
        expect(result.current.selectedMonth).toBe(2);
        expect(result.current.selectedDay).toBe(14);
      });

      it('should generate correct date string format', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        // Should be in YYYY-MM-DD format
        expect(result.current.currentDateString).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      });
    });

    describe('setSelectedYear', () => {
      it('should update the year', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedYear(2020);
        });

        expect(result.current.selectedYear).toBe(2020);
      });
    });

    describe('setSelectedMonth', () => {
      it('should update the month', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedMonth(5); // June (0-indexed)
        });

        expect(result.current.selectedMonth).toBe(5);
      });
    });

    describe('setSelectedDay', () => {
      it('should update the day', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedDay(15);
        });

        expect(result.current.selectedDay).toBe(15);
      });
    });

    describe('daysInMonth', () => {
      it('should return correct days for January', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedYear(2024);
          result.current.setSelectedMonth(0); // January
        });

        expect(result.current.daysInMonth).toBe(31);
      });

      it('should return correct days for February in leap year', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedYear(2024); // Leap year
          result.current.setSelectedMonth(1); // February
        });

        expect(result.current.daysInMonth).toBe(29);
      });

      it('should return correct days for February in non-leap year', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedYear(2025); // Not a leap year
          result.current.setSelectedMonth(1); // February
        });

        expect(result.current.daysInMonth).toBe(28);
      });
    });

    describe('currentDateString', () => {
      it('should format date with zero-padded month and day', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedYear(2024);
          result.current.setSelectedMonth(0); // January
          result.current.setSelectedDay(5);
        });

        expect(result.current.currentDateString).toBe('2024-01-05');
      });

      it('should format date correctly for double-digit month/day', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedYear(2024);
          result.current.setSelectedMonth(11); // December
          result.current.setSelectedDay(25);
        });

        expect(result.current.currentDateString).toBe('2024-12-25');
      });

      it('should not force the current date into the URL while navigating days', () => {
        const { result } = renderHook(() => useDateNavigation(resolveOpeningCensusDay()));

        act(() => {
          result.current.setSelectedYear(2024);
          result.current.setSelectedMonth(11);
          result.current.setSelectedDay(25);
        });

        expect(window.location.search).toBe('');
      });
    });
  });
});

describe('useExamRequestOrders', () => {
  const candidate = (key: string, name: string, insurance?: string): ExamRequestCandidate => ({
    key,
    label: key,
    patient: { patientName: name, insurance } as PatientData,
  });
  const census = [
    candidate('R1', 'PRIMERA SINTÉTICA', 'Fonasa'),
    candidate('R2', 'SEGUNDO SINTÉTICO', 'Isapre'),
    candidate('R3', 'TERCERA SINTÉTICA'),
  ];

  describe('useExamRequestOrders', () => {
    it('keeps the order of a patient moved to another bed: the key is patient and episode', () => {
      const { result, rerender } = renderHook(
        ({ candidates }) => useExamRequestOrders({ candidates, initialKey: '111:ep-1' }),
        {
          initialProps: {
            candidates: [
              { ...candidate('111:ep-1', 'PRIMERA SINTÉTICA'), label: 'R1' },
              { ...candidate('222:ep-2', 'SEGUNDO SINTÉTICO'), label: 'R2' },
            ],
          },
        }
      );
      act(() => result.current.togglePatient('222:ep-2'));
      act(() => result.current.toggleExam('HEMATOLOGIA|HEMOGRAMA'));
      rerender({
        candidates: [
          { ...candidate('111:ep-1', 'PRIMERA SINTÉTICA'), label: 'R1' },
          { ...candidate('222:ep-2', 'SEGUNDO SINTÉTICO'), label: 'R3' },
        ],
      });
      expect(result.current.orders).toHaveLength(2);
      expect(result.current.active?.label).toBe('R3');
      expect([...(result.current.active?.selectedExams ?? [])]).toEqual(['HEMATOLOGIA|HEMOGRAMA']);
    });

    it('lets the first candidate stand for a repeated key, for data and insurance alike', () => {
      const { result } = renderHook(() =>
        useExamRequestOrders({
          candidates: [
            candidate('111:ep-1', 'PRIMERA FILA', 'Fonasa'),
            candidate('111:ep-1', 'FILA REPETIDA', 'Isapre'),
          ],
          initialKey: '111:ep-1',
        })
      );
      expect(result.current.orders).toHaveLength(1);
      expect(result.current.active?.patient.patientName).toBe('PRIMERA FILA');
      expect(result.current.active?.prevision).toBe('FONASA');
    });

    it('never hands an order to a new occupant of the same bed', () => {
      const { result, rerender } = renderHook(
        ({ candidates }) => useExamRequestOrders({ candidates, initialKey: 'R1:ep-1' }),
        {
          initialProps: {
            candidates: [
              candidate('R1:ep-1', 'PRIMERA SINTÉTICA'),
              candidate('R2:ep-2', 'SEGUNDO SINTÉTICO'),
            ],
          },
        }
      );
      act(() => result.current.togglePatient('R2:ep-2'));
      act(() => result.current.toggleExam('HEMATOLOGIA|HEMOGRAMA'));
      // Bed R2 now holds another episode: the order of the previous patient leaves with them.
      rerender({
        candidates: [
          candidate('R1:ep-1', 'PRIMERA SINTÉTICA'),
          candidate('R2:ep-9', 'NUEVO SINTÉTICO'),
        ],
      });
      expect(result.current.orders.map(order => order.patient.patientName)).toEqual([
        'PRIMERA SINTÉTICA',
      ]);
      expect(result.current.isIncluded('R2:ep-9')).toBe(false);
      act(() => result.current.togglePatient('R2:ep-9'));
      expect(result.current.active?.selectedExams.size).toBe(0);
    });

    it('starts with the patient it was opened for, nothing marked and its insurance', () => {
      const { result } = renderHook(() =>
        useExamRequestOrders({ candidates: census, initialKey: 'R1' })
      );
      expect(result.current.orders).toHaveLength(1);
      expect(result.current.active?.key).toBe('R1');
      expect(result.current.active?.selectedExams.size).toBe(0);
      expect(result.current.active?.procedencia).toBe('Hospitalización');
      expect(result.current.active?.prevision).toBe('FONASA');
    });

    it('marks exams, origin and insurance on the active order only', () => {
      const { result } = renderHook(() =>
        useExamRequestOrders({ candidates: census, initialKey: 'R1' })
      );
      act(() => result.current.toggleExam('HEMATOLOGIA|HEMOGRAMA'));
      act(() => result.current.setProcedencia('Urgencia'));
      act(() => result.current.togglePatient('R2'));
      expect(result.current.active?.key).toBe('R2');
      expect(result.current.active?.prevision).toBe('ISAPRE');
      act(() => result.current.toggleExam('BIOQUIMICA|GLICEMIA'));
      act(() => result.current.setPrevision('FONASA B'));

      const [first, second] = result.current.orders;
      expect([...first.selectedExams]).toEqual(['HEMATOLOGIA|HEMOGRAMA']);
      expect(first.procedencia).toBe('Urgencia');
      expect(first.prevision).toBe('FONASA');
      expect([...second.selectedExams]).toEqual(['BIOQUIMICA|GLICEMIA']);
      expect(second.procedencia).toBe('Hospitalización');
      expect(second.prevision).toBe('FONASA B');

      act(() => result.current.toggleExam('BIOQUIMICA|GLICEMIA'));
      expect(result.current.active?.selectedExams.size).toBe(0);
    });

    it('removes a patient but always keeps one order, and moves to a neighbour', () => {
      const { result } = renderHook(() =>
        useExamRequestOrders({ candidates: census, initialKey: 'R1' })
      );
      act(() => result.current.togglePatient('R1'));
      expect(result.current.orders.map(order => order.key)).toEqual(['R1']);

      act(() => result.current.togglePatient('R2'));
      act(() => result.current.togglePatient('R3'));
      act(() => result.current.selectOrder('R2'));
      act(() => result.current.togglePatient('R2'));
      expect(result.current.orders.map(order => order.key)).toEqual(['R1', 'R3']);
      expect(result.current.active?.key).toBe('R3');
      expect(result.current.isIncluded('R2')).toBe(false);

      // Added again, it starts from nothing marked.
      act(() => result.current.togglePatient('R2'));
      expect(result.current.active?.key).toBe('R2');
      expect(result.current.active?.selectedExams.size).toBe(0);
    });

    it('shows the current census data and drops a patient that left the census', () => {
      const { result, rerender } = renderHook(
        ({ candidates }) => useExamRequestOrders({ candidates, initialKey: 'R1' }),
        { initialProps: { candidates: census } }
      );
      act(() => result.current.togglePatient('R2'));
      act(() => result.current.toggleExam('HEMATOLOGIA|HEMOGRAMA'));
      rerender({
        candidates: [candidate('R1', 'PRIMERA ACTUALIZADA', 'Fonasa'), census[2]],
      });
      expect(result.current.orders.map(order => order.patient.patientName)).toEqual([
        'PRIMERA ACTUALIZADA',
      ]);
      expect(result.current.active?.key).toBe('R1');
      act(() => result.current.toggleExam('BIOQUIMICA|GLICEMIA'));
      expect([...(result.current.active?.selectedExams ?? [])]).toEqual(['BIOQUIMICA|GLICEMIA']);
    });
  });
});
