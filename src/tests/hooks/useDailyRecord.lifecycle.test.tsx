// @vitest-environment jsdom
import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useDailyRecord } from '@/hooks/useDailyRecord';
import { createDailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { UIProvider } from '@/context/UIContext';
import { DataFactory } from '../factories/DataFactory';
import { createQueryClientTestWrapper } from '@/tests/utils/queryClientTestUtils';

const repo = await vi.hoisted(async () => {
  const { buildMockDailyRecordRepository } =
    await import('@/tests/factories/dailyRecordRepositoryMock');
  return vi.mocked(buildMockDailyRecordRepository());
});
vi.mock('@/application/ports/dailyRecordPort', () => ({
  defaultDailyRecordReadPort: repo,
  defaultDailyRecordWritePort: repo,
  defaultDailyRecordRepositoryPort: repo,
}));

const createWrapper = () =>
  createQueryClientTestWrapper({
    config: { defaultOptions: { queries: { gcTime: 0, staleTime: 0 } } },
    wrapChildren: children => <UIProvider>{children}</UIProvider>,
  }).wrapper;

describe('useDailyRecord lifecycle and guards', () => {
  const mockDate = '2025-01-01';
  let recordsMap: Record<string, DailyRecord>;

  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    recordsMap = { [mockDate]: DataFactory.createMockDailyRecord(mockDate) };
    repo.getForDate.mockImplementation(async date => recordsMap[date] ?? null);
    repo.getForDateWithMeta.mockImplementation(async date =>
      createDailyRecordReadResult(
        date,
        recordsMap[date] ?? null,
        recordsMap[date] ? 'indexeddb' : 'not_found'
      )
    );
    repo.updatePartial.mockImplementation(async date => ({
      date,
      state: 'confirmed',
      localCopy: 'current',
      savedHere: true,
    }));
    repo.initializeDay.mockImplementation(async date => {
      recordsMap[date] = DataFactory.createMockDailyRecord(date);
      return recordsMap[date];
    });
    repo.copyPatientToDateDetailed.mockImplementation(
      async (sourceDate, sourceBedId, targetDate, targetBedId) => ({
        sourceDate,
        sourceBedId,
        targetDate,
        targetBedId,
        outcome: 'clean',
        sourceCompatibilityIntensity: 'none',
        sourceMigrationRulesApplied: [],
      })
    );
  });

  it('should initialize with record for the given date', async () => {
    const { result } = renderHook(() => useDailyRecord(mockDate), { wrapper: createWrapper() });

    await waitFor(() => {
      expect(result.current.record).not.toBeNull();
      expect(result.current.record?.date).toBe(mockDate);
    });
    expect(repo.getForDateWithMeta).toHaveBeenCalledWith(mockDate, false);
  });

  it('should update record when date changes', async () => {
    const { result, rerender } = renderHook(({ date }) => useDailyRecord(date), {
      initialProps: { date: mockDate },
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.record).not.toBeNull());

    const newDate = '2025-01-02';
    recordsMap[newDate] = DataFactory.createMockDailyRecord(newDate);

    rerender({ date: newDate });

    await waitFor(() => {
      expect(result.current.record?.date).toBe(newDate);
    });
  });

  it('should not create a copied day before the selected day reaches 08:00', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-01T08:00:00-05:00'));

    const futureDate = '2025-01-02';
    const { result } = renderHook(() => useDailyRecord(futureDate), { wrapper: createWrapper() });

    let created = true;
    await act(async () => {
      created = await result.current.createDay(mockDate);
    });

    expect(created).toBe(false);
    expect(repo.initializeDay).not.toHaveBeenCalled();
  });

  it('should create a copied day when the selected day has reached 08:00', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2025-01-02T08:01:00-05:00'));

    const sourceDate = '2025-01-01';
    const targetDate = '2025-01-02';
    recordsMap[sourceDate] = DataFactory.createMockDailyRecord(sourceDate);
    const { result } = renderHook(() => useDailyRecord(targetDate), { wrapper: createWrapper() });

    let created = false;
    await act(async () => {
      created = await result.current.createDay(sourceDate);
    });

    expect(created).toBe(true);
    expect(repo.initializeDay).toHaveBeenCalledWith(targetDate, sourceDate);
  });

  describe('copyPatientToDate', () => {
    it('should copy patient to a future date and specific bed', async () => {
      // Setup source record
      recordsMap[mockDate] = DataFactory.createMockDailyRecord(mockDate, {
        beds: {
          R1: DataFactory.createMockPatient('R1', {
            patientName: 'John Doe',
            rut: '12345678-9',
          }),
        },
      });

      // Setup target record (future date, empty bed)
      const targetDate = '2025-01-02';
      recordsMap[targetDate] = DataFactory.createMockDailyRecord(targetDate);

      const { result } = renderHook(() => useDailyRecord(mockDate), { wrapper: createWrapper() });

      // Wait for initial load
      await waitFor(() => expect(result.current.record?.beds).toBeDefined());

      await act(async () => {
        await result.current.copyPatientToDate('R1', targetDate, 'R2');
      });

      // Verify copyPatientToDate called with correct arguments
      expect(repo.copyPatientToDateDetailed).toHaveBeenCalledWith(mockDate, 'R1', targetDate, 'R2');
    });
  });
  it('should not move patient if source bed is empty', async () => {
    recordsMap[mockDate] = DataFactory.createMockDailyRecord(mockDate, {
      beds: {
        R1: DataFactory.createMockPatient('R1', { patientName: '' }),
        R2: DataFactory.createMockPatient('R2', { patientName: '' }),
      },
    });

    const { result } = renderHook(() => useDailyRecord(mockDate), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.record?.beds['R1']).toBeDefined());

    act(() => {
      result.current.moveOrCopyPatient('move', 'R1', 'R2');
    });

    // Should NOT call updatePartial/save because source was empty
    expect(repo.updatePartial).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('should not update admissionDate to a future date', async () => {
    const { result } = renderHook(() => useDailyRecord(mockDate), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.record).not.toBeNull());

    const futureDateStr = '2099-01-01';

    act(() => {
      result.current.updatePatient('R1', 'admissionDate', futureDateStr);
    });

    expect(repo.updatePartial).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('should not create clinical crib in empty bed', async () => {
    recordsMap[mockDate] = DataFactory.createMockDailyRecord(mockDate, {
      beds: {
        R1: DataFactory.createMockPatient('R1', { patientName: '' }),
      },
    });

    const { result } = renderHook(() => useDailyRecord(mockDate), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.record?.beds['R1']).toBeDefined());

    act(() => {
      result.current.updateClinicalCrib('R1', 'create');
    });

    expect(repo.updatePartial).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('should not update crib admissionDate to a future date', async () => {
    const futureDateStr = '2099-01-01';

    recordsMap[mockDate] = DataFactory.createMockDailyRecord(mockDate, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Mom',
          clinicalCrib: DataFactory.createMockPatient('R1', {
            patientName: 'Baby',
            admissionDate: '2025-01-01',
          }),
        }),
      },
    });

    const { result } = renderHook(() => useDailyRecord(mockDate), { wrapper: createWrapper() });
    await waitFor(() => expect(result.current.record?.beds['R1'].clinicalCrib).toBeDefined());

    act(() => {
      result.current.updateClinicalCrib('R1', 'admissionDate', futureDateStr);
    });

    expect(repo.updatePartial).not.toHaveBeenCalled();
    expect(repo.save).not.toHaveBeenCalled();
  });
});
