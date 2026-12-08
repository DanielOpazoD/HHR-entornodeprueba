// @vitest-environment jsdom
import { useMoveCopyModalState } from '@/features/census/components/movements/useMoveCopyModalState';
import { useMoveCopyTargetRecord } from '@/features/census/components/movements/useMoveCopyTargetRecord';
import { usePatientActionMenu } from '@/features/census/components/patient-row/usePatientActionMenu';
import { usePatientBedConfigController } from '@/features/census/components/patient-row/usePatientBedConfigController';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { MouseEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';

describe('useMoveCopyModalState', () => {
  describe('useMoveCopyModalState', () => {
    it('initializes selected date from current record date when modal opens', async () => {
      const onSetTarget = vi.fn();
      const onConfirm = vi.fn();

      const { result } = renderHook(() =>
        useMoveCopyModalState({
          isOpen: true,
          type: 'copy',
          currentRecordDate: '2026-02-14',
          targetBedId: null,
          onSetTarget,
          onConfirm,
        })
      );

      await act(async () => {
        await Promise.resolve();
      });

      expect(result.current.selectedDate).toBe('2026-02-14');
    });

    it('resets target bed only when date actually changes', async () => {
      const onSetTarget = vi.fn();

      const { result } = renderHook(() =>
        useMoveCopyModalState({
          isOpen: true,
          type: 'copy',
          currentRecordDate: '2026-02-14',
          targetBedId: null,
          onSetTarget,
          onConfirm: vi.fn(),
        })
      );

      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        result.current.handleDateSelect('2026-02-14');
      });
      expect(onSetTarget).not.toHaveBeenCalled();

      act(() => {
        result.current.handleDateSelect('2026-02-15');
      });
      expect(onSetTarget).toHaveBeenCalledWith('');
    });

    it('confirms move without date payload and copy with selected date', async () => {
      const moveConfirm = vi.fn();
      const copyConfirm = vi.fn();

      const { result: moveResult } = renderHook(() =>
        useMoveCopyModalState({
          isOpen: true,
          type: 'move',
          currentRecordDate: '2026-02-14',
          targetBedId: 'R2',
          onSetTarget: vi.fn(),
          onConfirm: moveConfirm,
        })
      );

      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        moveResult.current.handleConfirm();
      });
      expect(moveConfirm).toHaveBeenCalledWith(undefined);

      const { result: copyResult } = renderHook(() =>
        useMoveCopyModalState({
          isOpen: true,
          type: 'copy',
          currentRecordDate: '2026-02-14',
          targetBedId: 'R2',
          onSetTarget: vi.fn(),
          onConfirm: copyConfirm,
        })
      );

      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        copyResult.current.handleDateSelect('2026-02-15');
      });
      act(() => {
        copyResult.current.handleConfirm();
      });
      expect(copyConfirm).toHaveBeenCalledWith('2026-02-15');
    });
  });
});

describe('useMoveCopyTargetRecord', () => {
  type Deferred<T> = {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
  };

  const createDeferred = <T>(): Deferred<T> => {
    let resolve: ((value: T) => void) | null = null;
    let reject: ((reason?: unknown) => void) | null = null;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });

    if (!resolve || !reject) {
      throw new Error('Deferred handlers were not initialized');
    }

    return { promise, resolve, reject };
  };

  describe('useMoveCopyTargetRecord', () => {
    it('returns current record when selected date is current date', async () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-14');
      const getRecordForDate = vi.fn();

      const { result } = renderHook(() =>
        useMoveCopyTargetRecord({
          isOpen: true,
          selectedDate: '2026-02-14',
          currentRecord,
          getRecordForDate,
        })
      );

      await waitFor(() => {
        expect(result.current.targetRecord).toEqual(currentRecord);
        expect(result.current.isLoading).toBe(false);
      });
      expect(getRecordForDate).not.toHaveBeenCalled();
    });

    it('ignores stale requests when date changes quickly', async () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-14');
      const olderResponse = createDeferred<DailyRecord | null>();
      const latestResponse = createDeferred<DailyRecord | null>();
      const getRecordForDate = vi
        .fn()
        .mockImplementationOnce(() => olderResponse.promise)
        .mockImplementationOnce(() => latestResponse.promise);

      const { result, rerender } = renderHook(
        ({ selectedDate }) =>
          useMoveCopyTargetRecord({
            isOpen: true,
            selectedDate,
            currentRecord,
            getRecordForDate,
          }),
        { initialProps: { selectedDate: '2026-02-13' } }
      );

      rerender({ selectedDate: '2026-02-15' });

      const latestRecord = DataFactory.createMockDailyRecord('2026-02-15');
      await act(async () => {
        latestResponse.resolve(latestRecord);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(result.current.targetRecord?.date).toBe('2026-02-15');
      });

      const staleRecord = DataFactory.createMockDailyRecord('2026-02-13');
      await act(async () => {
        olderResponse.resolve(staleRecord);
        await Promise.resolve();
      });

      expect(result.current.targetRecord?.date).toBe('2026-02-15');
    });

    it('resets state when modal closes', async () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-14');
      const getRecordForDate = vi.fn().mockResolvedValue(currentRecord);

      const { result, rerender } = renderHook(
        ({ isOpen }) =>
          useMoveCopyTargetRecord({
            isOpen,
            selectedDate: '2026-02-14',
            currentRecord,
            getRecordForDate,
          }),
        { initialProps: { isOpen: true } }
      );

      await waitFor(() => {
        expect(result.current.targetRecord?.date).toBe('2026-02-14');
      });

      rerender({ isOpen: false });

      await waitFor(() => {
        expect(result.current.targetRecord).toBeNull();
        expect(result.current.isLoading).toBe(false);
      });
    });

    it('reports loadFailed when target record fetch fails and recovers on retry', async () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-14');
      const recoveredRecord = DataFactory.createMockDailyRecord('2026-02-15');
      const getRecordForDate = vi
        .fn()
        .mockRejectedValueOnce(new Error('network down'))
        .mockResolvedValueOnce(recoveredRecord);

      const { result } = renderHook(() =>
        useMoveCopyTargetRecord({
          isOpen: true,
          selectedDate: '2026-02-15',
          currentRecord,
          getRecordForDate,
        })
      );

      await waitFor(() => {
        expect(result.current.loadFailed).toBe(true);
        expect(result.current.targetRecord).toBeNull();
        expect(result.current.isLoading).toBe(false);
      });

      act(() => {
        result.current.retry();
      });

      await waitFor(() => {
        expect(result.current.loadFailed).toBe(false);
        expect(result.current.targetRecord?.date).toBe('2026-02-15');
        expect(result.current.isLoading).toBe(false);
      });
      expect(getRecordForDate).toHaveBeenCalledTimes(2);
    });

    it('clears stale target record while loading a new date and sets loadFailed after error', async () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-14');
      const loadedRecord = DataFactory.createMockDailyRecord('2026-02-13');
      const pendingRequest = createDeferred<DailyRecord | null>();
      const getRecordForDate = vi
        .fn()
        .mockResolvedValueOnce(loadedRecord)
        .mockImplementationOnce(() => pendingRequest.promise);

      const { result, rerender } = renderHook(
        ({ selectedDate }) =>
          useMoveCopyTargetRecord({
            isOpen: true,
            selectedDate,
            currentRecord,
            getRecordForDate,
          }),
        { initialProps: { selectedDate: '2026-02-13' } }
      );

      await waitFor(() => {
        expect(result.current.targetRecord?.date).toBe('2026-02-13');
        expect(result.current.isLoading).toBe(false);
        expect(result.current.loadFailed).toBe(false);
      });

      rerender({ selectedDate: '2026-02-15' });

      await waitFor(() => {
        expect(result.current.targetRecord).toBeNull();
        expect(result.current.isLoading).toBe(true);
        expect(result.current.loadFailed).toBe(false);
      });

      await act(async () => {
        pendingRequest.reject(new Error('target fetch failed'));
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(result.current.loadFailed).toBe(true);
        expect(result.current.targetRecord).toBeNull();
        expect(result.current.isLoading).toBe(false);
      });

      // Switching back to the current day clears the failed state immediately.
      rerender({ selectedDate: '2026-02-14' });
      expect(result.current.loadFailed).toBe(false);
      expect(result.current.targetRecord).toEqual(currentRecord);
    });

    it('ignores stale request errors after newer selection succeeds', async () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-14');
      const staleRequest = createDeferred<DailyRecord | null>();
      const latestRecord = DataFactory.createMockDailyRecord('2026-02-15');
      const getRecordForDate = vi
        .fn()
        .mockImplementationOnce(() => staleRequest.promise)
        .mockResolvedValueOnce(latestRecord);

      const { result, rerender } = renderHook(
        ({ selectedDate }) =>
          useMoveCopyTargetRecord({
            isOpen: true,
            selectedDate,
            currentRecord,
            getRecordForDate,
          }),
        { initialProps: { selectedDate: '2026-02-13' } }
      );

      rerender({ selectedDate: '2026-02-15' });

      await waitFor(() => {
        expect(result.current.targetRecord?.date).toBe('2026-02-15');
        expect(result.current.loadFailed).toBe(false);
      });

      await act(async () => {
        staleRequest.reject(new Error('stale failure'));
        await Promise.resolve();
      });

      expect(result.current.loadFailed).toBe(false);
      expect(result.current.targetRecord?.date).toBe('2026-02-15');
    });

    it('does not refetch when current record object changes but date stays the same', async () => {
      const initialRecord = DataFactory.createMockDailyRecord('2026-02-14');
      const updatedRecord = {
        ...initialRecord,
        beds: {
          ...initialRecord.beds,
        },
        lastUpdated: new Date('2026-02-14T12:00:00.000Z').toISOString(),
      };
      const fetched = DataFactory.createMockDailyRecord('2026-02-15');
      const getRecordForDate = vi.fn().mockResolvedValue(fetched);

      const { result, rerender } = renderHook(
        ({ currentRecord }) =>
          useMoveCopyTargetRecord({
            isOpen: true,
            selectedDate: '2026-02-15',
            currentRecord,
            getRecordForDate,
          }),
        { initialProps: { currentRecord: initialRecord } }
      );

      await waitFor(() => {
        expect(result.current.targetRecord?.date).toBe('2026-02-15');
      });
      expect(getRecordForDate).toHaveBeenCalledTimes(1);

      rerender({ currentRecord: updatedRecord });

      await waitFor(() => {
        expect(result.current.targetRecord?.date).toBe('2026-02-15');
      });
      expect(getRecordForDate).toHaveBeenCalledTimes(1);
    });

    it('uses updated same-day bed data without reading storage', () => {
      const initial = DataFactory.createMockDailyRecord('2026-02-14');
      const read = vi.fn();
      const view = renderHook(
        ({ currentRecord }) =>
          useMoveCopyTargetRecord({
            isOpen: true,
            selectedDate: '2026-02-14',
            currentRecord,
            getRecordForDate: read,
          }),
        { initialProps: { currentRecord: initial } }
      );
      const updated = {
        ...initial,
        beds: { ...initial.beds, R2: { ...initial.beds.R2, patientName: 'Synthetic patient' } },
      };
      view.rerender({ currentRecord: updated });
      expect(view.result.current.targetRecord).toBe(updated);
      expect(view.result.current.isLoading).toBe(false);
      expect(read).not.toHaveBeenCalled();
    });
  });
});

describe('usePatientActionMenu', () => {
  describe('usePatientActionMenu', () => {
    it('returns utility actions according to blocked state', () => {
      const { result } = renderHook(() =>
        usePatientActionMenu({
          isBlocked: true,
          readOnly: false,
          onAction: vi.fn(),
        })
      );

      expect(result.current.utilityActions.map(action => action.action)).toEqual(['clear']);
    });

    it('runs row action and closes menu', () => {
      const onAction = vi.fn();
      const { result } = renderHook(() =>
        usePatientActionMenu({
          isBlocked: false,
          readOnly: false,
          onAction,
        })
      );

      act(() => {
        result.current.toggle();
      });
      expect(result.current.isOpen).toBe(true);

      act(() => {
        result.current.handleAction('copy');
      });

      expect(onAction).toHaveBeenCalledWith('copy');
      expect(result.current.isOpen).toBe(false);
    });

    it('runs optional handlers and closes menu', () => {
      const onViewHistory = vi.fn();
      const onViewExamRequest = vi.fn();
      const { result } = renderHook(() =>
        usePatientActionMenu({
          isBlocked: false,
          readOnly: false,
          onAction: vi.fn(),
          onViewHistory,
          onViewExamRequest,
        })
      );

      act(() => {
        result.current.toggle();
      });

      act(() => {
        result.current.handleViewHistory();
      });

      expect(onViewHistory).toHaveBeenCalledTimes(1);
      expect(result.current.isOpen).toBe(false);

      act(() => {
        result.current.toggle();
        result.current.handleViewExamRequest();
      });

      expect(onViewExamRequest).toHaveBeenCalledTimes(1);
      expect(result.current.isOpen).toBe(false);
    });
  });
});

describe('usePatientBedConfigController', () => {
  const buildBaseParams = () => ({
    admissionDate: '2026-02-10',
    currentDateString: '2026-02-15',
    patientName: 'Paciente Test',
    isBlocked: false,
    hasCompanion: false,
    hasClinicalCrib: true,
    isCunaMode: false,
    readOnly: false,
    onToggleCompanion: vi.fn(),
    onToggleClinicalCrib: vi.fn(),
    onUpdateClinicalCrib: vi.fn(),
  });

  describe('usePatientBedConfigController', () => {
    it('builds expected view state flags and days counter', () => {
      const { result } = renderHook(() => usePatientBedConfigController(buildBaseParams()));

      expect(result.current.viewState.daysHospitalized).toBe(5);
      expect(result.current.viewState.showMenu).toBe(true);
      expect(result.current.viewState.showClinicalCribToggle).toBe(true);
      expect(result.current.viewState.showClinicalCribActions).toBe(true);
    });

    it('routes menu actions to callbacks', () => {
      const params = buildBaseParams();
      const { result } = renderHook(() => usePatientBedConfigController(params));

      act(() => {
        result.current.handleToggleCompanion();
        result.current.handleToggleClinicalCrib();
        result.current.handleRemoveClinicalCrib({
          stopPropagation: vi.fn(),
        } as unknown as MouseEvent<HTMLElement>);
      });

      expect(params.onToggleCompanion).toHaveBeenCalledTimes(1);
      expect(params.onToggleClinicalCrib).toHaveBeenCalledTimes(1);
      expect(params.onUpdateClinicalCrib).toHaveBeenCalledWith('remove');
    });

    it('swallows rejected async companion toggles safely', async () => {
      const params = {
        ...buildBaseParams(),
        onToggleCompanion: vi.fn().mockRejectedValue(new Error('boom')),
      };
      const { result } = renderHook(() => usePatientBedConfigController(params));

      expect(() =>
        act(() => {
          result.current.handleToggleCompanion();
        })
      ).not.toThrow();
      await Promise.resolve();
      expect(params.onToggleCompanion).toHaveBeenCalledTimes(1);
    });
  });
});
