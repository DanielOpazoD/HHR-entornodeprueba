// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useCensusBootstrapPerf, useCensusRecordPerf } from '@/hooks/useDailyRecordSyncQuery';
import * as censusStartupPerf from '@/shared/runtime/censusStartupPerf';
import * as perfAudit from '@/shared/runtime/perfAudit';

let availableSpy: ReturnType<typeof vi.spyOn>;
let markSpy: ReturnType<typeof vi.spyOn>;
let flushSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  availableSpy = vi
    .spyOn(censusStartupPerf, 'recordCensusAvailability')
    .mockImplementation(() => {});
  markSpy = vi.spyOn(perfAudit, 'markPerf').mockImplementation(() => {});
  flushSpy = vi.spyOn(perfAudit, 'flushPerfReport').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it('does not attribute a previous day record to the newly selected day', () => {
  const { rerender } = renderHook(
    ({ date, recordDate, source }) => useCensusRecordPerf(date, recordDate, source),
    { initialProps: { date: 'a', recordDate: 'a', source: 'local' } }
  );
  expect(availableSpy).toHaveBeenLastCalledWith('a', true, true);
  rerender({ date: 'b', recordDate: 'a', source: 'local' });
  expect(availableSpy).toHaveBeenLastCalledWith('b', false, true);
  rerender({ date: 'b', recordDate: 'b', source: 'remote' });
  expect(availableSpy).toHaveBeenLastCalledWith('b', true, false);
});
it('keeps legacy record readiness distinct from the visible-table contract without free-form details', () => {
  const { rerender } = renderHook(({ date, phase }) => useCensusBootstrapPerf(date, phase), {
    initialProps: { date: 'private-day', phase: 'loading' },
  });
  expect(markSpy).not.toHaveBeenCalled();
  rerender({ date: 'private-day', phase: 'record_ready' });
  expect(markSpy).toHaveBeenCalledExactlyOnceWith('daily-record:ready');
  expect(flushSpy).toHaveBeenCalledExactlyOnceWith('daily-record:record_ready');
  expect(JSON.stringify(markSpy.mock.calls)).not.toContain('private-day');
});
