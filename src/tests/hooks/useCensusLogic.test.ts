// @vitest-environment jsdom
/**
 * useCensusLogic Hook Tests
 * Tests for census view logic and data management
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useCensusLogic } from '@/features/census/hooks/useCensusLogic';
import * as statsCalculator from '@/services/calculations/statsCalculator';
import * as censusPromptStateHook from '@/features/census/hooks/useCensusPromptState';
import { DataFactory } from '@/tests/factories/DataFactory';

const contextState = vi.hoisted(() => ({
  beds: null as Record<string, unknown> | null,
  bootstrapPhase: 'local_only' as string,
}));
const POPULATED_BEDS = {
  R1: { patientName: 'Patient 1', status: 'ESTABLE' },
  R2: { patientName: 'Patient 2', status: 'CRITICO' },
};

// Mock contexts with correct hook names
vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordBootstrapPhase: () => contextState.bootstrapPhase,
  useDailyRecordBeds: () => contextState.beds,
  useDailyRecordMeta: () => ({
    date: '2025-01-10',
    rayenCoverageCompletedAt: '',
    activeExtraBeds: [],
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

describe('useCensusLogic', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    contextState.beds = POPULATED_BEDS;
    contextState.bootstrapPhase = 'local_only';

    vi.mocked(statsCalculator.calculateStats).mockReturnValue(
      DataFactory.createMockStatistics({
        occupiedBeds: 10,
        availableCapacity: 10,
      })
    );
    vi.mocked(censusPromptStateHook.useCensusPromptState).mockReturnValue({
      status: 'available',
      date: '2025-01-09',
    });
  });

  describe('Initial State', () => {
    it('should return census data from context', () => {
      const { result } = renderHook(() => useCensusLogic('2025-01-10'));

      expect(result.current.beds).toBe(POPULATED_BEDS);
      expect(result.current.activeExtraBeds).toEqual([]);
    });

    it('should calculate stats from record', () => {
      const { result } = renderHook(() => useCensusLogic('2025-01-10'));

      expect(result.current.stats).toBeDefined();
      expect(statsCalculator.calculateStats).toHaveBeenCalled();
    });
  });

  describe('Copy prompt demand', () => {
    it.each([
      ['while the day is still loading', null, 'remote_record_bootstrapping', false],
      ['for a day only known locally so far', null, 'local_only', false],
      ['once the day is confirmed empty', null, 'confirmed_empty', true],
      ['for a populated day', POPULATED_BEDS, 'confirmed_empty', false],
    ])('asks for the copy source only %s', (_case, beds, bootstrapPhase, enabled) => {
      contextState.beds = beds;
      contextState.bootstrapPhase = bootstrapPhase;
      renderHook(() => useCensusLogic('2025-01-10'));
      expect(censusPromptStateHook.useCensusPromptState).toHaveBeenCalledWith(
        '2025-01-10',
        enabled
      );
    });
  });

  it('exposes the copy source for the selected census day', () => {
    const { result } = renderHook(() => useCensusLogic('2025-01-10'));
    expect(result.current.copySource).toEqual({ status: 'available', date: '2025-01-09' });
  });

  describe('Actions', () => {
    it('should expose createDay action', () => {
      const { result } = renderHook(() => useCensusLogic('2025-01-10'));

      expect(typeof result.current.createDay).toBe('function');
    });
  });
});
