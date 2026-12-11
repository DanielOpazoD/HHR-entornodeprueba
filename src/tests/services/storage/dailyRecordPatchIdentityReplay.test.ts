import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { A, E, reconnect } from './dayRecordOutboxHarness';
import {
  local,
  queue,
  readStored,
  remote,
  remoteWrite,
  resetDay,
  writeDay,
} from './dayRecordDaySupport';
import { getValueAtPath } from '@/services/repositories/conflictResolutionUtils';
import { hasUnchangedPatchBase } from '@/services/storage/sync/dailyRecordPatchBase';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { SyncTask } from '@/services/storage/syncQueueTypes';

beforeEach(() => resetDay('user:synthetic-patch-identity'));
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('ordinary clinical patch identity', () => {
  it.each([
    ['bed', 'patient'],
    ['bed', 'episode'],
    ['crib', 'patient'],
    ['crib', 'episode'],
  ] as const)(
    'drops a stale field without writing it to a different %s %s',
    async (slot, change) => {
      const before = E();
      const after = E(
        change === 'patient'
          ? {
              patientName: 'Otra persona sintética',
              rut: '55.555.555-5',
            }
          : { clinicalEpisodeId: 'ep-readmission' }
      );
      const path = slot === 'bed' ? 'beds.R6.pathology' : 'beds.R4.clinicalCrib.pathology';
      await readStored(
        slot === 'bed' ? { R4: A(), R6: before } : { R4: A('R4', { clinicalCrib: before }) },
        undefined,
        { revision: 1 }
      );
      await writeDay({ [path]: 'EDICION SOLO PARA EL EPISODIO ORIGINAL' });
      const [pending] = await queue();
      expect(pending.patchBaseValues?.[path]).toBe('Dx E');
      remoteWrite(
        slot === 'bed' ? { R4: A(), R6: after } : { R4: A('R4', { clinicalCrib: after }) },
        '2026-10-24T10:15:00.000Z',
        { revision: 2, lastChangedPaths: [path] }
      );

      await reconnect();

      expect(getValueAtPath(remote(), path)).toBe('Dx E');
      expect(getValueAtPath(remote(), path.replace('pathology', 'clinicalEpisodeId'))).toBe(
        after.clinicalEpisodeId
      );
      expect(await queue()).toEqual([]);
      expect(getValueAtPath(await local(), path)).toBe('Dx E');
      await reconnect();
      expect(await queue()).toEqual([]);
      expect(getValueAtPath(remote(), path)).toBe('Dx E');
    }
  );

  it('publishes an ordinary edit with the original identities after another bed changes', async () => {
    await readStored({ R4: A(), R6: E() }, undefined, { revision: 1 });
    await writeDay({ 'beds.R6.pathology': 'EDICION COMPATIBLE' });
    remoteWrite(
      { R4: A('R4', { pathology: 'OTRA EDICION COMPATIBLE' }), R6: E() },
      '2026-10-24T10:15:00.000Z',
      { revision: 2, lastChangedPaths: ['beds.R4.pathology'] }
    );

    await reconnect();

    expect(remote().beds.R6.pathology).toBe('EDICION COMPATIBLE');
    expect(remote().beds.R4.pathology).toBe('OTRA EDICION COMPATIBLE');
    expect((await local()).beds.R6.pathology).toBe('EDICION COMPATIBLE');
    expect(await queue()).toEqual([]);
  });
});

describe('staffing patch rebase base checks (W22-SAVE-B)', () => {
  const buildStaffingTask = (
    overrides: Partial<SyncTask> = {},
    localOverrides: Partial<ReturnType<typeof DataFactory.createMockDailyRecord>> = {}
  ) => {
    const base = DataFactory.createMockDailyRecord('2026-10-24', {
      lastUpdated: '2026-10-24T10:00:00.000Z',
      nurses: [],
      nursesDayShift: ['SINTETICA BASE'],
      tensDayShift: ['SINTETICO BASE'],
    });
    const localRecord = {
      ...base,
      nursesDayShift: ['SINTETICA A'],
      ...localOverrides,
    };
    const task: SyncTask = {
      opId: 'op-staffing-1',
      type: 'UPDATE_DAILY_RECORD',
      key: 'daily:2026-10-24',
      payload: localRecord,
      timestamp: Date.now(),
      retryCount: 0,
      status: 'PENDING',
      patchBaseValues: { nursesDayShift: ['SINTETICA BASE'] },
      syncContract: {
        mutationId: 'mut-staffing-1',
        expectedVersion: '2026-10-24T10:00:00.000Z',
        changedPaths: ['nursesDayShift'],
      },
      ...overrides,
    };
    return { base, localRecord, task };
  };

  it('allows rebasing a staffing shift edit when remote changed only an independent shift or handoff field (including trailing empty slot padding)', () => {
    const { base, localRecord, task } = buildStaffingTask();
    const remoteRecord = {
      ...base,
      lastUpdated: '2026-10-24T10:05:00.000Z',
      nursesDayShift: ['SINTETICA BASE', ''],
      tensDayShift: ['SINTETICO DIRECTO'],
      handoffNovedadesDayShift: 'NOVEDAD REMOTA',
    };

    expect(hasUnchangedPatchBase(task, remoteRecord, localRecord)).toBe(true);
  });

  it('blocks rebasing when another writer modified the same staffing shift remotely', () => {
    const { base, localRecord, task } = buildStaffingTask();
    const remoteRecord = {
      ...base,
      lastUpdated: '2026-10-24T10:05:00.000Z',
      nursesDayShift: ['SINTETICA REMOTA'],
    };

    expect(hasUnchangedPatchBase(task, remoteRecord, localRecord)).toBe(false);
  });

  it('blocks rebasing a shift summary edit when remote independently modified coupled staffingDetailsV1', () => {
    const { base, localRecord, task } = buildStaffingTask();
    const remoteRecord = {
      ...base,
      lastUpdated: '2026-10-24T10:05:00.000Z',
      nursesDayShift: ['SINTETICA BASE'],
      staffingDetailsV1: {
        day: {
          nurses: [
            {
              id: 'n-1',
              name: 'SINTETICA BASE',
              role: 'nurse' as const,
              slotType: 'standard' as const,
              standardSlotIndex: 0,
              startTime: '08:00',
              endTime: '20:00',
            },
          ],
          tens: [],
        },
        night: { nurses: [], tens: [] },
      },
    };

    expect(hasUnchangedPatchBase(task, remoteRecord, localRecord)).toBe(false);
  });
});
