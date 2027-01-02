// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { createNotFoundDailyRecordReadResult } from '@/services/repositories/dailyRecordReadResultController';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import {
  admitSyntheticSession,
  clearSyntheticSession,
  replaceStoredSessionOwner,
} from '@/tests/utils/syntheticSession';
import * as operationalTelemetryRecorderModule from '@/services/observability/operationalTelemetryRecorder';
import {
  clearPostDeployRecentRecordRefreshMarker,
  executePostDeployRecentRecordRefresh,
  readPostDeployRecentRecordRefreshMarker,
  writePostDeployRecentRecordRefreshMarker,
  type PostDeployRecentRecordRefreshMarker,
} from '@/services/config/postDeployRecentRecordRefresh';

const today = '2026-11-10';
const yesterday = '2026-11-09';
const buildMarker = (): PostDeployRecentRecordRefreshMarker => ({
  version: 1,
  reason: 'version-change',
  fromVersion: 'deploy-001',
  toVersion: 'deploy-002',
  createdAt: '2026-05-09T03:00:00.000Z',
});
const absence = (date: string, confirmed: boolean) =>
  createDailyRecordQueryResult(null, {
    ...createNotFoundDailyRecordReadResult(date, 'missing'),
    serverConfirmed: confirmed,
    availabilityState: confirmed ? 'confirmed_missing' : 'unconfirmed_missing',
  });

const refreshArgs = () => ({
  todayDateString: today,
  readMarker: buildMarker,
  clearMarker: vi.fn(),
  readRemoteRecord: vi.fn(async (date: string) => absence(date, true)),
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  admitSyntheticSession('user:synthetic-A', 'synthetic-A');
  operationalTelemetryRecorderModule.clearOperationalTelemetryEvents();
});
afterEach(() => {
  operationalTelemetryRecorderModule.clearOperationalTelemetryEvents();
  clearSyntheticSession();
  localStorage.clear();
  vi.restoreAllMocks();
});

it('stores and reads a deploy-change refresh marker', () => {
  writePostDeployRecentRecordRefreshMarker({
    fromVersion: 'deploy-001',
    toVersion: 'deploy-002',
    now: new Date('2026-05-09T03:00:00.000Z'),
  });
  expect(readPostDeployRecentRecordRefreshMarker()).toEqual(buildMarker());
  clearPostDeployRecentRecordRefreshMarker();
  expect(readPostDeployRecentRecordRefreshMarker()).toBeNull();
});

it('clears the marker when the server answers for today and yesterday, including confirmed absence', async () => {
  const args = refreshArgs();
  expect(await executePostDeployRecentRecordRefresh(args)).toMatchObject({
    status: 'completed',
    dates: [today, yesterday],
  });
  expect(args.readRemoteRecord.mock.calls).toEqual([[today], [yesterday]]);
  expect(args.clearMarker).toHaveBeenCalledOnce();
});

it.each([today, yesterday])('keeps the marker when the read for %s is unconfirmed', async date => {
  const args = refreshArgs();
  args.readRemoteRecord.mockImplementation(async day => absence(day, day !== date));
  const result = await executePostDeployRecentRecordRefresh(args);
  expect(result.status).toBe('failed');
  expect(args.clearMarker).not.toHaveBeenCalled();
  expect(args.readRemoteRecord.mock.calls).toEqual(
    date === today ? [[today]] : [[today], [yesterday]]
  );
});

it('keeps the marker when a read throws', async () => {
  const args = refreshArgs();
  args.readRemoteRecord.mockRejectedValueOnce(new Error('synthetic offline'));
  expect((await executePostDeployRecentRecordRefresh(args)).status).toBe('failed');
  expect(args.clearMarker).not.toHaveBeenCalled();
});

it.each(['owner change', 'same-owner readmission', 'owner key change'] as const)(
  'stops after a %s during the read',
  async change => {
    const telemetrySpy = vi.spyOn(operationalTelemetryRecorderModule, 'recordOperationalTelemetry');
    const args = refreshArgs();
    args.readRemoteRecord.mockImplementation(async date => {
      if (change === 'same-owner readmission') {
        setSessionGeneration(null);
        setSessionGeneration('synthetic-A', 'user:synthetic-A');
      } else if (change === 'owner change') {
        admitSyntheticSession('user:synthetic-B', 'synthetic-B');
      } else {
        replaceStoredSessionOwner('user:synthetic-B');
      }
      return absence(date, true);
    });
    expect((await executePostDeployRecentRecordRefresh(args)).status).toBe('interrupted');
    expect(args.readRemoteRecord.mock.calls).toEqual([[today]]);
    expect(args.clearMarker).not.toHaveBeenCalled();
    expect(telemetrySpy).not.toHaveBeenCalled();
    expect(operationalTelemetryRecorderModule.getOperationalTelemetryEvents()).toEqual([]);
  }
);
