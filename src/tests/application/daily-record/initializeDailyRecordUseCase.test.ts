import { beforeEach, describe, expect, it, vi } from 'vitest';
import { executeInitializeDailyRecord } from '@/application/daily-record/initializeDailyRecordUseCase';
import {
  clearAvailableBuildUpdate,
  getAvailableBuildUpdate,
} from '@/shared/runtime/appBuildUpdateSignal';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('initializeDailyRecordUseCase', () => {
  beforeEach(() => {
    clearAvailableBuildUpdate();
  });
  it('returns success for clean initialization', async () => {
    const record = DataFactory.createMockDailyRecord('2026-03-05');
    const repository = {
      initializeDay: vi.fn().mockResolvedValue({
        record,
        date: '2026-03-05',
        outcome: 'clean',
        sourceCompatibilityIntensity: 'none',
        sourceMigrationRulesApplied: [],
      }),
    };

    const outcome = await executeInitializeDailyRecord({
      date: '2026-03-05',
      repository,
    });

    expect(outcome.status).toBe('success');
    expect(outcome.data.record).toBe(record);
  });

  it('returns degraded for repaired initialization', async () => {
    const record = DataFactory.createMockDailyRecord('2026-03-05');
    const repository = {
      initializeDay: vi.fn().mockResolvedValue({
        record,
        date: '2026-03-05',
        outcome: 'repaired',
        sourceCompatibilityIntensity: 'legacy_schema_bridge',
        sourceMigrationRulesApplied: ['bridge-legacy'],
      }),
    };

    const outcome = await executeInitializeDailyRecord({
      date: '2026-03-05',
      copyFromDate: '2026-03-04',
      repository,
    });

    expect(outcome.status).toBe('degraded');
    expect(outcome.issues[0]?.code).toBe('legacy_schema_bridge');
  });

  it('returns failed without a record when the repository throws', async () => {
    const repository = { initializeDay: vi.fn().mockRejectedValue(new Error('disk full')) };

    const outcome = await executeInitializeDailyRecord({ date: '2026-03-05', repository });

    expect(outcome.status).toBe('failed');
    expect(outcome.data.record).toBeNull();
    expect(outcome.issues[0]?.message).toBe('disk full');
  });

  it('translates stale chunk load failures to a friendly update message and signals the banner', async () => {
    const repository = {
      initializeDay: vi
        .fn()
        .mockRejectedValue(
          new TypeError(
            'Failed to fetch dynamically imported module: https://hhr-hospitalizados.app/assets/clinicalDayCarryover-DBfXkKMx.js'
          )
        ),
    };

    const outcome = await executeInitializeDailyRecord({ date: '2026-12-30', repository });

    expect(outcome.status).toBe('failed');
    expect(outcome.issues[0]?.userSafeMessage).toContain('nueva versión disponible');
    expect(getAvailableBuildUpdate()).toMatchObject({ reason: 'chunk-load-error' });
  });
});
