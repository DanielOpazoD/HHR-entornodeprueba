// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SYNC_TONE, SYNC_TONE_INFO_VARIANT } from '@/features/rayen-import/components/syncTone';
import { mocks, resetRayenButton, createRayenImportState } from './rayenImportButtonTestFixtures';
import { RayenImportButton } from '@/features/rayen-import/components/RayenImportButton';

vi.mock('@/features/rayen-import/hooks/useSyncQueueMonitor', () => ({
  useSyncQueueMonitor: () => ({
    stats: { pending: 0, failed: 1, conflict: 0, retrying: 0, oldestPendingAgeMs: 0 },
    operations: [],
    refresh: vi.fn(),
  }),
}));

describe('RayenImportButton sync indicator', () => {
  beforeEach(() => {
    resetRayenButton({ report: null });
    mocks.useDailyRecordRecord.mockReturnValue({
      rayenSync: {
        at: '2026-07-14T10:00:00.000Z',
        by: 'Daniel Opazo',
        runId: 'run-partial',
        status: 'partial',
        coverage: { total: 10, completed: 9, errors: 1, sourceErrors: 0 },
      },
      rayenSyncHistory: [
        {
          id: 'run-partial',
          startedAt: '2026-07-14T10:00:00.000Z',
          completedAt: '2026-07-14T10:02:00.000Z',
          by: 'Daniel Opazo',
          status: 'partial',
          coverage: { total: 10, completed: 9, errors: 1, sourceErrors: 0 },
          changes: { admissions: 0, updates: 0, moves: 0, discharges: 0, unchanged: 10 },
        },
      ],
    });
    mocks.useRayenImport.mockReturnValue(
      createRayenImportState({
        execution: {
          context: null,
          pending: null,
          stage: { type: 'syncing_clinical' },
          outcome: { structuralConflicts: 0, skippedItems: 0 },
        },
      })
    );
  });

  it('uses a neutral processing indicator instead of a warning tone while synchronizing', () => {
    render(<RayenImportButton />);

    const indicator = screen.getByTestId('rayen-sync-history-indicator');
    expect(indicator).not.toHaveAttribute('data-tone');
    expect(indicator).toHaveClass(SYNC_TONE_INFO_VARIANT.idle.dot);
    expect(indicator).not.toHaveClass(SYNC_TONE.review.dot, SYNC_TONE.action.dot, 'animate-pulse');
  });
});
