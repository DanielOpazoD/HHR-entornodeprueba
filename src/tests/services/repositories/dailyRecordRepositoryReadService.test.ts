// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  getAuthoritativeForDate,
  getForDateWithMeta,
  getLocalForDate,
  getLocalForDateWithMeta,
} from '@/services/repositories/dailyRecordRepositoryReadService';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

// Local-only reads against the real Dexie store (fake-indexeddb). Reads that involve Firestore
// run against the real emulator in
// src/tests/emulator-ui/dailyRecordRepositoryReadService.emulator-ui.test.ts.

const date = '2026-03-19';

const buildRecord = (lastUpdated: string, beds: Record<string, unknown> = {}): DailyRecord =>
  asStoredDailyRecordShape({
    date,
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated,
    nurses: [],
    nursesDayShift: [],
    nursesNightShift: [],
    tensDayShift: [],
    tensNightShift: [],
    activeExtraBeds: [],
    handoffDayChecklist: {},
    handoffNightChecklist: {},
    handoffNightReceives: [],
    handoffNovedadesDayShift: '',
    handoffNovedadesNightShift: '',
    medicalHandoffNovedades: '',
    schemaVersion: 1,
  });

describe('dailyRecordRepositoryReadService on the real local store', () => {
  beforeEach(async () => {
    await hospitalDB.dailyRecords.clear();
    await hospitalDB.syncQueue.clear();
    setFirestoreEnabled(true);
    window.localStorage.clear();
    window.__HHR_E2E_OVERRIDE__ = undefined;
  });

  it('rejects invalid e2e seed JSON with its storage key instead of reading it as absent', async () => {
    await hospitalDB.dailyRecords.put(buildRecord('2026-03-19T12:00:00.000Z'));
    window.__HHR_E2E_OVERRIDE__ = {};
    localStorage.setItem('hanga_roa_hospital_data', '{invalid');

    await expect(getLocalForDate(date)).rejects.toThrow('hanga_roa_hospital_data');
  });

  it('rejects an empty e2e seed value while preserving absence of the key', async () => {
    window.__HHR_E2E_OVERRIDE__ = {};
    localStorage.setItem('hanga_roa_hospital_data', '');

    await expect(getLocalForDate(date)).rejects.toThrow('hanga_roa_hospital_data');
  });

  it('keeps an absent e2e seed as no record', async () => {
    window.__HHR_E2E_OVERRIDE__ = {};

    await expect(getLocalForDate(date)).resolves.toBeNull();
  });

  it('ignores invalid e2e storage without the override', async () => {
    const local = buildRecord('2026-03-19T12:00:00.000Z');
    await hospitalDB.dailyRecords.put(local);
    localStorage.setItem('hanga_roa_hospital_data', '{invalid');

    await expect(getLocalForDate(date)).resolves.toEqual(local);
  });

  it('fails closed when structural planning has no remote authority', async () => {
    await hospitalDB.dailyRecords.put(buildRecord('2026-03-19T12:00:00.000Z'));
    setFirestoreEnabled(false);

    await expect(getAuthoritativeForDate(date)).rejects.toThrow(
      'requiere una versión autoritativa remota'
    );
  });

  it('returns stored local record with no pending-write metadata in online-first mode', async () => {
    const local = buildRecord('2026-03-19T12:00:05.000Z');
    await hospitalDB.dailyRecords.put(local);

    await expect(getLocalForDateWithMeta(date)).resolves.toEqual({
      record: local,
      hasPendingWrites: false,
      hasPendingWritesForDate: false,
      writeState: 'none',
    });
  });

  it('returns null record with no pending-write metadata when the date is absent locally', async () => {
    await expect(getLocalForDateWithMeta(date)).resolves.toEqual({
      record: null,
      hasPendingWrites: false,
      hasPendingWritesForDate: false,
      writeState: 'none',
    });
  });

  it('uses the E2E runtime override as the remote record over a stale local copy', async () => {
    await hospitalDB.dailyRecords.put(
      buildRecord('2026-03-19T08:00:00.000Z', {
        R1: { bedId: 'R1', patientName: 'INDEXEDDB STALE', handoffNote: '' },
      })
    );
    const localSeed = buildRecord('2026-03-19T12:00:00.000Z', {
      R1: {
        bedId: 'R1',
        patientName: 'LOCAL SEEDED',
        rut: '11.111.111-1',
        admissionDate: date,
        pathology: 'LOCAL DX',
        handoffNote: 'LOCAL NOTE',
      },
    });
    const remoteOverride = buildRecord('2026-03-19T09:00:00.000Z', {
      R1: {
        bedId: 'R1',
        patientName: 'REMOTE CANONICAL',
        rut: '11.111.111-1',
        admissionDate: date,
        pathology: 'REMOTE DX',
        handoffNote: '',
      },
    });
    window.localStorage.setItem('hanga_roa_hospital_data', JSON.stringify({ [date]: localSeed }));
    window.__HHR_E2E_OVERRIDE__ = { [date]: remoteOverride };

    const result = await getForDateWithMeta(date);

    expect(result.record?.beds.R1.patientName).toBe('REMOTE CANONICAL');
    expect(result.record?.beds.R1.pathology).toBe('REMOTE DX');
    expect(result.record?.beds.R1.handoffNote).toBe('');
  });

  it('scopes legacy UPDATE_DAILY_RECORD pending flags strictly to the matching date', async () => {
    const ownerKey = 'user:synthetic-legacy-scope';
    const { SESSION_OWNER_KEY } = await import('@/services/session/sessionOwnerKey');
    const { setSessionGeneration } = await import('@/services/session/sessionStorageTransition');
    localStorage.setItem(SESSION_OWNER_KEY, ownerKey);
    setSessionGeneration('gen-scope', ownerKey, 'nurse_hospital');
    await hospitalDB.syncQueue.add({
      opId: 'legacy-other-day',
      type: 'UPDATE_DAILY_RECORD',
      key: 'daily:2026-03-18',
      ownerKey,
      payload: { date: '2026-03-18' },
      timestamp: Date.now(),
      retryCount: 0,
      status: 'PENDING',
    } as unknown as import('@/services/storage/syncQueueTypes').SyncTask);

    const unrelatedDay = await getLocalForDateWithMeta('2026-03-19');
    expect(unrelatedDay).toMatchObject({
      hasPendingWrites: false,
      hasPendingWritesForDate: false,
      writeState: 'none',
    });

    const matchingDay = await getLocalForDateWithMeta('2026-03-18');
    expect(matchingDay).toMatchObject({
      hasPendingWrites: true,
      hasPendingWritesForDate: true,
      writeState: 'failed',
    });
  });
});
