import { setEmulatorFirebaseBinding } from '@/tests/emulator/emulatorFirebaseBinding';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { setActiveHospitalId } from '@/constants/activeHospital';
import { resolveFirestoreRulesEmulatorConfig } from '@/tests/security/firestoreRulesEmulatorConfig';

let activeDb: unknown;
setEmulatorFirebaseBinding({
  getDb: () => {
    return activeDb;
  },
});

import {
  getAvailableDatesFromFirestore,
  getPreviousRecordDateFromFirestore,
  getRecordPagesFromFirestore,
  getRecordFromFirestore,
  getRecordFromFirestoreDetailed,
  getRecordsRangeFromFirestore,
  getMonthRecordsFromFirestore,
  subscribeToRecord,
} from '@/services/storage/firestore/firestoreRecordQueries';

const path = (id: string) => `hospitals/hanga_roa/dailyRecords/${id}`;
const record = (date: string) => ({
  date,
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  nurses: [],
  activeExtraBeds: [],
  lastUpdated: `${date}T12:00:00Z`,
});

describe('record queries against the real server', () => {
  let environment: RulesTestEnvironment;
  beforeAll(async () => {
    const config = resolveFirestoreRulesEmulatorConfig(process.env.FIRESTORE_EMULATOR_HOST);
    if (!['127.0.0.1', 'localhost'].includes(config.host))
      throw new Error('Local emulator required');
    // The required CLI launcher loads firestore.rules; do not upload the same rules again.
    // The denied-range test below also verifies that the emulator enforces them.
    environment = await initializeTestEnvironment({
      projectId: 'demo-hhr-n5d-record-queries',
      firestore: config,
    });
  });
  beforeEach(async () => {
    setActiveHospitalId('hanga_roa');
    await environment.clearFirestore();
  });
  beforeAll(() => {
    activeDb = environment
      .authenticatedContext('synthetic-n5d-nurse', {
        email: 'hospitalizados@hospitalhangaroa.cl',
        role: 'nurse_hospital',
      })
      .firestore();
  });
  afterAll(async () => {
    await environment?.cleanup();
  });
  const seed = (entries: Array<[string, Record<string, unknown>]>) =>
    environment.withSecurityRulesDisabled(async context => {
      const batch = context.firestore().batch();
      for (const [id, data] of entries) batch.set(context.firestore().doc(path(id)), data);
      await batch.commit();
    });
  const seedDates = (dates: string[]) => seed(dates.map(date => [date, record(date)]));

  it('returns all date ids descending, including documents without a date field', async () => {
    await seedDates(['2026-03-10', '2026-03-12', '2026-03-11']);
    await seed([['2026-03-09', { beds: {} }]]);
    expect(await getAvailableDatesFromFirestore()).toEqual([
      '2026-03-12',
      '2026-03-11',
      '2026-03-10',
      '2026-03-09',
    ]);
  });

  it('finds the nearest earlier id across gaps, even without a date field', async () => {
    await seedDates(['2025-12-31', '2026-03-01', '2026-03-02', '2026-03-30', '2026-04-01']);
    await seed([['2026-01-01', { beds: {} }]]);
    expect(await getPreviousRecordDateFromFirestore('2026-04-01')).toBe('2026-03-30');
    expect(await getPreviousRecordDateFromFirestore('2026-03-01')).toBe('2026-01-01');
    expect(await getPreviousRecordDateFromFirestore('2025-12-31')).toBeNull();
  });

  it('includes earlier records with no indexed date across more than one page', async () => {
    const dates = Array.from(
      { length: 22 },
      (_, index) => '2025-12-' + String(index + 1).padStart(2, '0')
    );
    await seed(dates.map(id => [id, { beds: {} }]));
    expect(await getPreviousRecordDateFromFirestore('2026-01-01')).toBe('2025-12-22');
    expect(await getPreviousRecordDateFromFirestore('2025-12-21')).toBe('2025-12-20');
  });

  it('reads and maps a single server record and confirms a missing record', async () => {
    await seedDates(['2026-03-14']);
    expect(await getRecordFromFirestore('2026-03-14')).toMatchObject({
      date: '2026-03-14',
      beds: {},
    });
    expect(await getRecordFromFirestoreDetailed('2026-03-14', { source: 'server' })).toMatchObject({
      status: 'resolved',
      serverConfirmed: true,
      hasPendingWrites: false,
    });
    expect(await getRecordFromFirestoreDetailed('2026-03-15', { source: 'server' })).toEqual({
      status: 'missing',
      serverConfirmed: true,
      record: null,
    });
    expect(await getRecordFromFirestore('2026-03-15')).toBeNull();
  });

  it('opens a day whose staff lists keep an empty first slot or carry an item that is not text', async () => {
    await seed([
      [
        '2026-03-16',
        {
          ...record('2026-03-16'),
          nursesDayShift: ['', 'Ana Pérez'],
          nursesNightShift: [7, 'Ñusta Tuki'],
          tensDayShift: [false, 'Rosa', 'María José'],
        },
      ],
    ]);

    const read = await getRecordFromFirestoreDetailed('2026-03-16', { source: 'server' });
    expect(read).toMatchObject({ status: 'resolved', serverConfirmed: true });
    // Staff lists are positional: each name stays in the slot it was saved in.
    expect(read.record).toMatchObject({
      nursesDayShift: ['', 'Ana Pérez'],
      nursesNightShift: ['', 'Ñusta Tuki'],
      tensDayShift: ['', 'Rosa', 'María José'],
    });
  });

  it('returns inclusive date ranges ascending and only the requested month', async () => {
    await seedDates(['2026-01-31', '2026-02-01', '2026-02-14', '2026-02-28', '2026-03-01']);
    for (const requireServer of [false, true]) {
      const rows = await getRecordsRangeFromFirestore('2026-02-01', '2026-02-28', {
        requireServer,
      });
      expect(rows.map(row => row.date)).toEqual(['2026-02-01', '2026-02-14', '2026-02-28']);
      expect(rows[0].beds.R1.patientName).toBe('');
    }
    expect((await getMonthRecordsFromFirestore(2026, 1)).map(row => row.date)).toEqual([
      '2026-02-01',
      '2026-02-14',
      '2026-02-28',
    ]);
    expect(
      await getRecordsRangeFromFirestore('2025-01-01', '2025-01-31', { requireServer: true })
    ).toEqual([]);
  });

  it('reads a confirmed range by day ID, including a legacy record without a date field', async () => {
    await seed([
      ['2026-02-01', record('2026-02-01')],
      ['2026-02-14', { beds: {}, lastUpdated: '2026-02-14T12:00:00Z' }],
      ['2026-03-01', record('2026-03-01')],
    ]);
    const rows = await getRecordsRangeFromFirestore('2026-02-01', '2026-02-28', {
      requireServer: true,
      byDocumentId: true,
    });
    expect(rows.map(row => row.date)).toEqual(['2026-02-01', '2026-02-14']);
    const legacy = await getRecordFromFirestoreDetailed('2026-02-14', { source: 'server' });
    expect(legacy).toMatchObject({ status: 'resolved', record: rows[1] });
  });

  it('fetches only the first seven records of a 31-day month for the census email', async () => {
    const dates = Array.from({ length: 31 }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')}`);
    await seedDates(dates);
    const month = await getMonthRecordsFromFirestore(2026, 2);
    const throughSeventh = await getMonthRecordsFromFirestore(2026, 2, '2026-03-07');
    expect(month.map(record => record.date)).toEqual(dates);
    expect(throughSeventh).toEqual(month.slice(0, 7));
  });

  it('paginates tied dates without losing documents and excludes missing date fields', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')}`);
    await seed(ids.map(id => [id, { ...record('2026-03-01'), lastUpdated: `${id}T12:00:00Z` }]));
    await seed([['2026-03-22', { beds: {} }]]);
    const pages = [];
    try {
      for await (const page of getRecordPagesFromFirestore()) {
        pages.push(page);
        setActiveHospitalId('synthetic-other-hospital');
      }
    } finally {
      setActiveHospitalId('hanga_roa');
    }
    expect(pages.map(page => page.length)).toEqual([20, 1]);
    expect(pages.flat().map(row => row.lastUpdated)).toEqual(
      [...ids].reverse().map(id => `${id}T12:00:00Z`)
    );
  });

  it('orders pages by date and checks the empty final page at an exact multiple', async () => {
    const dates = Array.from({ length: 20 }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')}`);
    await seedDates(dates);
    const pages = [];
    for await (const page of getRecordPagesFromFirestore()) pages.push(page);
    expect(pages.map(page => page.length)).toEqual([20, 0]);
    expect(pages.flat().map(row => row.date)).toEqual([...dates].reverse());
    const controller = new AbortController();
    const iterator = getRecordPagesFromFirestore(controller.signal);
    expect((await iterator.next()).value).toHaveLength(20);
    controller.abort();
    await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects a denied range, date list or previous day instead of reporting none', async () => {
    await seedDates(['2026-03-10']);
    activeDb = environment.unauthenticatedContext().firestore();
    try {
      await expect(
        getRecordsRangeFromFirestore('2026-03-01', '2026-03-31', { requireServer: true })
      ).rejects.toMatchObject({ code: 'permission-denied' });
      await expect(getAvailableDatesFromFirestore()).rejects.toMatchObject({
        code: 'permission-denied',
      });
      await expect(getPreviousRecordDateFromFirestore('2026-03-11')).rejects.toMatchObject({
        code: 'permission-denied',
      });
    } finally {
      activeDb = environment
        .authenticatedContext('synthetic-n5d-nurse', {
          email: 'hospitalizados@hospitalhangaroa.cl',
          role: 'nurse_hospital',
        })
        .firestore();
    }
  });

  it('delivers server-confirmed subscription data and then a confirmed deletion', async () => {
    await seedDates(['2026-03-14']);
    const received: Array<{ record: unknown; pending: boolean; metadata: unknown }> = [];
    const unsubscribe = subscribeToRecord('2026-03-14', (value, pending, metadata) =>
      received.push({ record: value, pending, metadata })
    );
    try {
      await vi.waitFor(
        () =>
          expect(received).toContainEqual({
            record: expect.objectContaining({ date: '2026-03-14' }),
            pending: false,
            metadata: { fromCache: false, hasPendingWrites: false },
          }),
        { timeout: 10000 }
      );
      await environment.withSecurityRulesDisabled(context =>
        context.firestore().doc(path('2026-03-14')).delete()
      );
      await vi.waitFor(
        () =>
          expect(received).toContainEqual({
            record: null,
            pending: false,
            metadata: { fromCache: false, hasPendingWrites: false },
          }),
        { timeout: 10000 }
      );
    } finally {
      unsubscribe();
    }
  });
});
