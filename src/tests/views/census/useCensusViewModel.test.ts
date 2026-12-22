// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCensusViewModel } from '@/features/census/hooks/useCensusViewModel';
import { useTableConfig } from '@/context/TableConfigContext';
import * as statsCalculator from '@/services/calculations/statsCalculator';
import * as censusPromptStateHook from '@/features/census/hooks/useCensusPromptState';
import { DataFactory } from '@/tests/factories/DataFactory';

const contextState = vi.hoisted(() => ({
  beds: null as Record<string, unknown> | null,
  activeExtraBeds: [] as string[],
  bootstrapPhase: 'local_only' as string,
}));

const POPULATED_BEDS = {
  R1: { patientName: 'Patient 1', status: 'ESTABLE' },
  R2: { patientName: 'Patient 2', status: 'CRITICO' },
};

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordBootstrapPhase: () => contextState.bootstrapPhase,
  useDailyRecordBeds: () => contextState.beds,
  useDailyRecordMeta: () => ({
    date: '2026-02-15',
    rayenCoverageCompletedAt: '',
    activeExtraBeds: contextState.activeExtraBeds,
  }),
}));

vi.mock('@/context/useDailyRecordScopedActions', () => ({
  useDailyRecordDayActions: () => ({
    createDay: vi.fn(),
    resetDay: vi.fn(),
  }),
}));

vi.mock('@/services/calculations/statsCalculator');
vi.mock('@/features/census/hooks/useCensusPromptState', () => ({
  useCensusPromptState: vi.fn(),
}));
vi.mock('@/context/TableConfigContext');

describe('useCensusViewModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    contextState.beds = POPULATED_BEDS;
    contextState.activeExtraBeds = [];
    contextState.bootstrapPhase = 'local_only';

    vi.mocked(statsCalculator.calculateStats).mockReturnValue(
      DataFactory.createMockStatistics({
        occupiedBeds: 10,
        availableCapacity: 10,
      })
    );
    vi.mocked(censusPromptStateHook.useCensusPromptState).mockReturnValue({
      status: 'available',
      date: '2026-02-14',
    });
    vi.mocked(useTableConfig).mockReturnValue({ config: { pageMargin: 24 } } as ReturnType<
      typeof useTableConfig
    >);
  });

  it('returns empty visible beds and margin style when record does not exist', () => {
    contextState.beds = null;

    const { result } = renderHook(() => useCensusViewModel('2026-02-15'));

    expect(result.current.visibleBeds).toEqual([]);
    expect(result.current.stats).toBeNull();
    expect(result.current.marginStyle).toEqual({ padding: '0 24px' });
  });

  it('builds visible beds from active extra beds and computes stats', () => {
    contextState.beds = POPULATED_BEDS;
    contextState.activeExtraBeds = ['BOX1'];
    vi.mocked(useTableConfig).mockReturnValue({ config: { pageMargin: 20 } } as ReturnType<
      typeof useTableConfig
    >);

    const { result } = renderHook(() => useCensusViewModel('2026-02-15'));

    expect(result.current.visibleBeds.some(bed => bed.id === 'BOX1')).toBe(true);
    expect(result.current.stats).toBeDefined();
    expect(statsCalculator.calculateStats).toHaveBeenCalledWith(POPULATED_BEDS);
    expect(result.current.copySource).toEqual({ status: 'available', date: '2026-02-14' });
    expect(typeof result.current.createDay).toBe('function');
  });

  it.each([
    ['while the day is still loading', null, 'remote_record_bootstrapping', false],
    ['for a day only known locally so far', null, 'local_only', false],
    ['once the day is confirmed empty', null, 'confirmed_empty', true],
    ['for a populated day', POPULATED_BEDS, 'confirmed_empty', false],
  ])('asks for the copy source only %s', (_case, beds, bootstrapPhase, enabled) => {
    contextState.beds = beds;
    contextState.bootstrapPhase = bootstrapPhase;
    renderHook(() => useCensusViewModel('2026-02-15'));
    expect(censusPromptStateHook.useCensusPromptState).toHaveBeenCalledWith('2026-02-15', enabled);
  });
});
