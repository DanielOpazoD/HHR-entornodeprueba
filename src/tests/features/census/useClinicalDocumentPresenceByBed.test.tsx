// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';
import { useClinicalDocumentPresenceByBed } from '@/features/census/hooks/useClinicalDocumentPresenceByBed';
import { executeCountClinicalDocumentsByEpisodeKeys } from '@/application/clinical-documents/clinicalDocumentUseCases';
import {
  createQueryClientTestWrapper,
  alwaysRefetchDefaults,
} from '@/tests/utils/queryClientTestUtils';
import { BedType } from '@/types/domain/beds';

const warnMock = vi.hoisted(() => vi.fn());

vi.mock('@/application/clinical-documents/clinicalDocumentUseCases', () => ({
  executeCountClinicalDocumentsByEpisodeKeys: vi.fn(),
}));

vi.mock('@/services/utils/loggerService', () => ({
  logger: {
    child: () => ({
      warn: warnMock,
    }),
  },
}));

describe('useClinicalDocumentPresenceByBed', () => {
  const unifiedRows: UnifiedBedRow[] = [
    {
      kind: 'occupied',
      id: 'row-r1',
      bed: { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false },
      data: {
        patientName: 'Paciente',
        rut: '1-9',
        admissionDate: '2026-03-05',
      },
      isSubRow: false,
    } as UnifiedBedRow,
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(executeCountClinicalDocumentsByEpisodeKeys).mockResolvedValue({
      status: 'success',
      data: {},
      issues: [],
    });
  });

  it('does not query clinical documents when disabled', () => {
    const { wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(
      () =>
        useClinicalDocumentPresenceByBed({
          unifiedRows,
          currentDateString: '2026-03-05',
          enabled: false,
        }),
      { wrapper }
    );

    expect(result.current).toEqual({});
    expect(executeCountClinicalDocumentsByEpisodeKeys).not.toHaveBeenCalled();
  });

  it('leaves the count unknown when the first read fails', async () => {
    vi.mocked(executeCountClinicalDocumentsByEpisodeKeys).mockRejectedValueOnce(
      new Error('denied')
    );
    const { wrapper, queryClient } = createQueryClientTestWrapper();

    const { result } = renderHook(
      () =>
        useClinicalDocumentPresenceByBed({
          unifiedRows,
          currentDateString: '2026-03-05',
          enabled: true,
        }),
      { wrapper }
    );

    await waitFor(() => expect(queryClient.getQueryCache().getAll()[0].state.status).toBe('error'));
    expect(result.current).not.toHaveProperty('R1');
    expect(warnMock).toHaveBeenCalled();
  });

  it('keeps confirmed document indicators during a failed refresh and recovers on success', async () => {
    vi.mocked(executeCountClinicalDocumentsByEpisodeKeys)
      .mockResolvedValueOnce({
        status: 'success',
        data: { '1-9__2026-03-05': 1 },
        issues: [],
      })
      .mockResolvedValueOnce({
        status: 'failed',
        data: {},
        userSafeMessage: 'No se pudo actualizar la presencia documental.',
        issues: [{ kind: 'unknown', message: 'temporary failure' }],
      });
    const { queryClient, wrapper } = createQueryClientTestWrapper();
    const { result } = renderHook(
      () =>
        useClinicalDocumentPresenceByBed({
          unifiedRows,
          currentDateString: '2026-03-05',
          enabled: true,
        }),
      { wrapper }
    );

    await waitFor(() => expect(result.current.R1).toBe(1));
    await queryClient.invalidateQueries({ queryKey: ['clinicalDocuments', 'presenceByBed'] });

    expect(executeCountClinicalDocumentsByEpisodeKeys).toHaveBeenCalledTimes(2);
    expect(result.current.R1).toBe(1);
    expect(warnMock).toHaveBeenCalledWith(
      'Failed to resolve clinical document presence',
      'No se pudo actualizar la presencia documental.'
    );

    await queryClient.invalidateQueries({ queryKey: ['clinicalDocuments', 'presenceByBed'] });
    await waitFor(() => expect(result.current.R1).toBe(0));
  });

  it('caches only episode counts and keeps badge data stable when counts do not change', async () => {
    vi.mocked(executeCountClinicalDocumentsByEpisodeKeys)
      .mockResolvedValueOnce({
        status: 'success',
        issues: [],
        data: { '1-9__2026-03-05': 1 },
      })
      .mockResolvedValueOnce({
        status: 'success',
        issues: [],
        data: { '1-9__2026-03-05': 1 },
      });
    const { wrapper, queryClient } = createQueryClientTestWrapper();
    const { result } = renderHook(
      () =>
        useClinicalDocumentPresenceByBed({
          unifiedRows,
          currentDateString: '2026-03-05',
          enabled: true,
        }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.R1).toBe(1));
    const query = queryClient.getQueryCache().getAll()[0];
    const cached = query.state.data;
    const badges = result.current;
    expect(cached).toEqual({ '1-9__2026-03-05': 1 });
    await queryClient.invalidateQueries({ queryKey: ['clinicalDocuments', 'presenceByBed'] });
    expect(executeCountClinicalDocumentsByEpisodeKeys).toHaveBeenCalledTimes(2);
    expect(query.state.data).toBe(cached);
    expect(result.current).toBe(badges);
  });

  it('defaults beds without matching episode count to zero', async () => {
    vi.mocked(executeCountClinicalDocumentsByEpisodeKeys).mockResolvedValueOnce({
      status: 'success',
      data: { '10.000.102-0__2026-03-05': 3 },
      issues: [],
    });
    const { wrapper } = createQueryClientTestWrapper();

    const { result } = renderHook(
      () =>
        useClinicalDocumentPresenceByBed({
          unifiedRows,
          currentDateString: '2026-03-05',
          enabled: true,
        }),
      { wrapper }
    );

    await waitFor(() => {
      expect(result.current).toEqual({ R1: 0 });
    });
  });

  it('marks a bed with the aggregated count for its episode key', async () => {
    vi.mocked(executeCountClinicalDocumentsByEpisodeKeys).mockResolvedValueOnce({
      status: 'success',
      data: { '1-9__2026-03-05': 2 },
      issues: [],
    });
    const { wrapper } = createQueryClientTestWrapper();

    const { result } = renderHook(
      () =>
        useClinicalDocumentPresenceByBed({
          unifiedRows,
          currentDateString: '2026-03-05',
          enabled: true,
        }),
      { wrapper }
    );

    await waitFor(() => {
      expect(result.current).toEqual({ R1: 2 });
    });
  });

  it('prefers userSafeMessage when the presence count fails with a typed outcome', async () => {
    vi.mocked(executeCountClinicalDocumentsByEpisodeKeys).mockResolvedValueOnce({
      status: 'failed',
      data: {},
      userSafeMessage: 'La presencia documental no está disponible temporalmente.',
      issues: [{ kind: 'unknown', message: 'raw failure' }],
    });
    const { wrapper } = createQueryClientTestWrapper();

    renderHook(
      () =>
        useClinicalDocumentPresenceByBed({
          unifiedRows,
          currentDateString: '2026-03-05',
          enabled: true,
        }),
      { wrapper }
    );

    await waitFor(() => {
      expect(warnMock).toHaveBeenCalledWith(
        'Failed to resolve clinical document presence',
        'La presencia documental no está disponible temporalmente.'
      );
    });
  });

  it('queries only the newly added episode when one bed changes while keeping other beds cached', async () => {
    vi.mocked(executeCountClinicalDocumentsByEpisodeKeys).mockImplementation(async keys => ({
      status: 'success',
      data: Object.fromEntries(keys.map(key => [key, key.startsWith('1-9') ? 2 : 1])),
      issues: [],
    }));
    const { wrapper } = createQueryClientTestWrapper();

    const secondBedRow: UnifiedBedRow = {
      kind: 'occupied',
      id: 'row-r2',
      bed: { id: 'R2', name: 'R2', type: BedType.MEDIA, isCuna: false },
      data: {
        patientName: 'Paciente Dos',
        rut: '2-7',
        admissionDate: '2026-03-05',
      },
      isSubRow: false,
    } as UnifiedBedRow;

    const { result, rerender } = renderHook(
      ({ rows }) =>
        useClinicalDocumentPresenceByBed({
          unifiedRows: rows,
          currentDateString: '2026-03-05',
          enabled: true,
        }),
      { wrapper, initialProps: { rows: unifiedRows } }
    );

    await waitFor(() => expect(result.current).toEqual({ R1: 2 }));
    expect(executeCountClinicalDocumentsByEpisodeKeys).toHaveBeenCalledTimes(1);
    expect(executeCountClinicalDocumentsByEpisodeKeys).toHaveBeenLastCalledWith([
      '1-9__2026-03-05',
    ]);

    rerender({ rows: [...unifiedRows, secondBedRow] });

    await waitFor(() => expect(result.current).toEqual({ R1: 2, R2: 1 }));
    // Only the new bed's episode triggers an RPC; R1 stays cached without refetching.
    expect(executeCountClinicalDocumentsByEpisodeKeys).toHaveBeenCalledTimes(2);
    expect(executeCountClinicalDocumentsByEpisodeKeys).toHaveBeenLastCalledWith([
      '2-7__2026-03-05',
    ]);
  });

  it('refreshes the badges every 10 minutes and suppresses tab-return refetches while fresh', async () => {
    vi.useFakeTimers();
    // Worst case: refetch even fresh data on every tab return, so only the
    // query's own options can prevent the extra read.
    const { queryClient, wrapper } = createQueryClientTestWrapper({
      config: { defaultOptions: alwaysRefetchDefaults },
    });
    const reads = () => vi.mocked(executeCountClinicalDocumentsByEpisodeKeys).mock.calls.length;
    const returnToTab = () =>
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
    try {
      renderHook(
        () =>
          useClinicalDocumentPresenceByBed({
            unifiedRows,
            currentDateString: '2026-03-05',
            enabled: true,
          }),
        { wrapper }
      );
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(reads()).toBe(1);

      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
      returnToTab();
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(reads()).toBe(1);

      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000 - 1));
      expect(reads()).toBe(1);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(reads()).toBe(2);

      await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000 + 1));
      returnToTab();
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(reads()).toBe(3);
    } finally {
      focusManager.setFocused(undefined);
      queryClient.clear();
      vi.useRealTimers();
    }
  });
});
