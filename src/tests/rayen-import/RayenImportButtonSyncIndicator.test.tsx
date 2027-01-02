// @vitest-environment jsdom
import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mocks,
  resetRayenButton,
  createRayenImportState,
  renderRayenButton as render,
} from './rayenImportButtonTestFixtures';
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

  it('does not attach a pending save badge to the Eloísa history while synchronizing', () => {
    render(<RayenImportButton />);
    expect(screen.getByTestId('rayen-sync-history-button')).toBeVisible();
    expect(screen.queryByTestId('rayen-sync-history-indicator')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Guardado pendiente · Ver detalle' })).toBeNull();
  });
});
