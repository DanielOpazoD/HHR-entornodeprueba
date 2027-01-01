// @vitest-environment jsdom
import { renderHook as renderHookBare } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';
import { useCensusViewModel } from '@/features/census/hooks/useCensusViewModel';
import * as statsCalculator from '@/services/calculations/statsCalculator';
import * as censusPromptStateHook from '@/features/census/hooks/useCensusPromptState';
import { getDefaultConfig } from '@/services/storage/tableConfigService';
import { DataFactory } from '@/tests/factories/DataFactory';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestTableConfigValue,
} from '@/tests/support/censusTestHarness';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { PatientStatus } from '@/types/domain/patientClassification';

const contextState: {
  beds: DailyRecord['beds'] | null;
  activeExtraBeds: string[];
  bootstrapPhase: DailyRecordContextType['bootstrapPhase'];
  pageMargin: number;
} = {
  beds: null,
  activeExtraBeds: [],
  bootstrapPhase: 'local_only',
  pageMargin: 24,
};

const POPULATED_BEDS = {
  R1: DataFactory.createMockPatient('R1', {
    patientName: 'Patient 1',
    status: PatientStatus.ESTABLE,
  }),
  R2: DataFactory.createMockPatient('R2', {
    patientName: 'Patient 2',
    status: PatientStatus.GRAVE,
  }),
};

vi.mock('@/services/calculations/statsCalculator');
vi.mock('@/features/census/hooks/useCensusPromptState', () => ({
  useCensusPromptState: vi.fn(),
}));

const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(
    CensusTestHarness,
    {
      dailyRecord: createCensusTestDailyRecordValue({
        date: '2026-02-15',
        ...(contextState.beds ? { beds: contextState.beds } : { record: null }),
        activeExtraBeds: contextState.activeExtraBeds,
        overrides: { bootstrapPhase: contextState.bootstrapPhase },
      }),
      tableConfig: createCensusTestTableConfigValue({
        config: { ...getDefaultConfig(), pageMargin: contextState.pageMargin },
      }),
    },
    children
  );
const renderHook = <Result>(callback: () => Result) => renderHookBare(callback, { wrapper });

describe('useCensusViewModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    contextState.beds = POPULATED_BEDS;
    contextState.activeExtraBeds = [];
    contextState.bootstrapPhase = 'local_only';
    contextState.pageMargin = 24;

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
    contextState.pageMargin = 20;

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
  ] as const)('asks for the copy source only %s', (_case, beds, bootstrapPhase, enabled) => {
    contextState.beds = beds;
    contextState.bootstrapPhase = bootstrapPhase;
    renderHook(() => useCensusViewModel('2026-02-15'));
    expect(censusPromptStateHook.useCensusPromptState).toHaveBeenCalledWith('2026-02-15', enabled);
  });
});
