import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import type { FluidBalanceRecord } from '@/types/domain/patient';

const firestore = vi.hoisted(() => ({
  doc: vi.fn((_db: unknown, path: string, id: string) => ({ path: `${path}/${id}` })),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  runTransaction: vi.fn(),
  serverTimestamp: vi.fn(() => 'SERVER_TIME'),
}));
vi.mock('firebase/firestore', async importOriginal => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  ...firestore,
}));

import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import {
  addManualDiuresis,
  extendWithSavedDays,
  groupCompleteFluidDays,
  mergeManualDiuresis,
  readingFromSavedDays,
  readSavedFluidBalance,
  saveFluidBalanceReading,
  savePatientWeight,
  voidManualDiuresis,
  type StoredFluidBalance,
} from '@/services/repositories/fluidBalanceArchive';

const adapter = {
  readyFirestore: Promise.resolve(),
  getDb: () => ({}),
  getAuth: () => ({ currentUser: { uid: 'user_nurse' } }),
} as unknown as FirebaseConfigRuntimeAdapter;
const urine = (when: string, ml: number): FluidBalanceRecord => ({
  key: when,
  at: Date.parse(`${when}:00Z`),
  kind: 'out',
  name: 'Diuresis',
  isUrine: true,
  ml,
});
const stored = (over: Partial<StoredFluidBalance> = {}): StoredFluidBalance => ({
  days: {},
  unread: 0,
  weightKg: null,
  manual: [],
  ...over,
});
const midnight = (day: string) => Date.parse(`${day}T00:00:00Z`);
/** A day read once it was over, unless another moment is given. */
const day = (
  iso: string,
  records: FluidBalanceRecord[] = [],
  until = midnight(iso) + 86_400_000
) => ({
  [iso]: { records, until },
});
const saved = (data: Record<string, unknown> | null) =>
  firestore.getDoc.mockResolvedValue({ exists: () => data !== null, data: () => data });

describe('days of a balance read', () => {
  const records = [urine('2026-03-09T10:00', 1), urine('2026-03-11T02:00', 2)];
  const days = (now: string) =>
    groupCompleteFluidDays({ records, windowStart: '2026-03-08' }, '2026-03-10', new Date(now));

  it('keeps every whole day, also the ones without records', () => {
    expect(days('2026-04-01T12:00:00Z')).toEqual({
      ...day('2026-03-08'),
      ...day('2026-03-09', [records[0]!]),
      ...day('2026-03-10'),
    });
  });

  it('takes the small hours of the next day while they are the present', () => {
    // 03:00 and 19:00 of the 11th in Rapa Nui, UTC-5 in March.
    expect(days('2026-03-11T08:00:00Z')['2026-03-11']).toEqual({
      records: [records[1]],
      until: Date.parse('2026-03-11T03:00:00Z'),
    });
    expect(days('2026-03-12T00:00:00Z')).not.toHaveProperty('2026-03-11');
    // 10:00 of the 9th: nobody knows the 10th yet.
    expect(days('2026-03-09T15:00:00Z')).not.toHaveProperty('2026-03-10');
  });

  it('puts older saved days before a read, but never across a day nobody read', () => {
    const live = { records: [records[0]!], unread: 0, windowStart: '2026-03-08' };
    const old = urine('2026-03-06T10:00', 5);
    const lost = urine('2026-03-04T10:00', 9);
    const extended = extendWithSavedDays(
      live,
      stored({
        days: {
          ...day('2026-03-04', [lost]),
          ...day('2026-03-06', [old]),
          ...day('2026-03-07'),
        },
      })
    );
    expect(extended).toMatchObject({ windowStart: '2026-03-06', records: [old, records[0]] });
    expect(extendWithSavedDays(live, stored({ days: day('2026-03-06', [old]) }))).toBe(live);
    // The eve was read only until noon: what follows is unknown, not empty.
    const noon = Date.parse('2026-03-07T12:00:00Z');
    expect(extendWithSavedDays(live, stored({ days: day('2026-03-07', [], noon) }))).toBe(live);
  });

  it('reads the saved days up to the moment each one was known', () => {
    const noon = Date.parse('2026-03-10T12:00:00Z');
    const at = (days: StoredFluidBalance['days']) =>
      readingFromSavedDays(stored({ days }), '2026-03-10');
    const eve = day('2026-03-09', [records[0]!]);
    // Another day saved later says nothing about the noon of this one.
    expect(
      at({ ...eve, ...day('2026-03-10', [], noon), ...day('2026-03-15', [records[1]!]) })
    ).toEqual({ windowStart: '2026-03-09', records: [records[0]], unread: 0, readUntil: noon });
    expect(at({ ...eve, ...day('2026-03-10') })?.readUntil).toBe(midnight('2026-03-11'));
    // With a day known in part, the run starts after it.
    expect(at({ ...day('2026-03-09', [], noon - 86_400_000), ...day('2026-03-10') })).toMatchObject(
      {
        windowStart: '2026-03-10',
      }
    );
    expect(readingFromSavedDays(null, '2026-03-10')).toBeNull();
    expect(readingFromSavedDays(stored({ weightKg: 70 }), '2026-03-10')).toBeNull();
  });
});

describe('fluid balance archive', () => {
  const RECORD = urine('2026-03-09T10:00', 300);
  const reading = (records = [RECORD], unread = 0) => ({
    records,
    unread,
    windowStart: '2026-03-09',
  });
  const save = (id: string, value = reading()) =>
    saveFluidBalanceReading(id, '2026-03-10', value, adapter);
  beforeEach(() => {
    vi.clearAllMocks();
    setFirestoreEnabled(true);
    firestore.setDoc.mockResolvedValue(undefined);
  });

  it('writes only the days that changed, signed and without patient data', async () => {
    saved({ days: { ...day('2026-03-08'), ...day('2026-03-10') }, unread: 0 });
    await save('900301');
    expect(firestore.setDoc).toHaveBeenCalledExactlyOnceWith(
      { path: expect.stringMatching(/\/fluidBalances\/900301$/) },
      {
        encounterId: '900301',
        days: day('2026-03-09', [RECORD]),
        unread: 0,
        readAt: 'SERVER_TIME',
        updatedAt: 'SERVER_TIME',
        updatedBy: 'user_nurse',
      },
      {
        mergeFields: [
          'days.2026-03-09',
          'unread',
          'readAt',
          'encounterId',
          'updatedAt',
          'updatedBy',
        ],
      }
    );
    // The same answer again costs nothing; a deletion in Eloísa is a change.
    await save('900301');
    expect(firestore.getDoc).toHaveBeenCalledTimes(1);
    expect(firestore.setDoc).toHaveBeenCalledTimes(1);
    await save('900301', reading([]));
    expect(firestore.setDoc.mock.calls[1]![1]).toMatchObject({ days: day('2026-03-09') });
  });

  it('writes a day again when it ends, and no open day that did not change', async () => {
    const noon = Date.parse('2026-03-10T12:00:00Z');
    vi.useFakeTimers({ now: new Date('2026-03-10T20:00:00Z'), toFake: ['Date'] });
    try {
      saved({
        days: { ...day('2026-03-09', [RECORD]), ...day('2026-03-10', [], noon) },
        unread: 0,
      });
      await save('900307');
      expect(firestore.setDoc).not.toHaveBeenCalled();
      vi.setSystemTime(new Date('2026-03-12T20:00:00Z'));
      await save('900307');
      await save('900307');
      expect(firestore.setDoc).toHaveBeenCalledTimes(1);
      expect(firestore.setDoc.mock.calls[0]![1].days).toEqual(day('2026-03-10'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('opens no document for a stay without balance and writes nothing it could not compare', async () => {
    saved(null);
    await save('900302', reading([]));
    firestore.getDoc.mockRejectedValue(new Error('permission-denied'));
    await expect(save('900303')).rejects.toThrow('permission-denied');
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it('remembers the unreadable entries of the days a shorter read did not see', async () => {
    saved({ days: day('2026-03-01'), unread: 2 });
    await save('900304');
    expect(firestore.setDoc.mock.calls[0]![1]).toMatchObject({ unread: 2 });
  });

  it('leaves out a saved day it cannot read whole and answers even if Firestore does not', async () => {
    saved({
      days: {
        '2026-03-08': { records: [RECORD] },
        '2026-03-09': { records: [RECORD, { ml: 'x' }], until: 1 },
        ...day('2026-03-10', [RECORD]),
      },
      weightKg: 70,
    });
    expect(await readSavedFluidBalance('900305', adapter)).toEqual({
      days: day('2026-03-10', [RECORD]),
      weightKg: 70,
      unread: 0,
      manual: [],
    });
    firestore.getDoc.mockReturnValue(new Promise(() => undefined));
    await expect(readSavedFluidBalance('900305', adapter, 5)).rejects.toThrow('no respondió');
  });

  it('saves the weight without touching the days', async () => {
    await savePatientWeight('900306', 80.5, adapter);
    expect(firestore.setDoc.mock.calls[0]!.slice(1)).toEqual([
      {
        encounterId: '900306',
        weightKg: 80.5,
        updatedAt: 'SERVER_TIME',
        updatedBy: 'user_nurse',
      },
      { mergeFields: ['weightKg', 'encounterId', 'updatedAt', 'updatedBy'] },
    ]);
  });
});

describe('diuresis added in HHR', () => {
  const at = Date.parse('2026-03-10T14:00:00Z');
  const entry = { at, ml: 300, createdAt: 'T', createdBy: 'user_nurse' };
  const set = vi.fn();
  const inServer = (manual?: Record<string, unknown>) =>
    firestore.runTransaction.mockImplementation((_db, run) =>
      run({ get: async () => ({ data: () => manual && { manual } }), set })
    );
  beforeEach(() => {
    set.mockReset();
    setFirestoreEnabled(true);
  });

  it('writes only its own entry, signed, and returns every one', async () => {
    inServer({ b: { ...entry, at: at + 1 } });
    const found = await addManualDiuresis('900401', { id: 'a', at, ml: 300 }, adapter);
    expect(found).toEqual([
      { id: 'b', at: at + 1, ml: 300, isVoided: false },
      { id: 'a', at, ml: 300, isVoided: false },
    ]);
    const [, data, options] = set.mock.calls[0]!;
    expect(data).toMatchObject({
      encounterId: '900401',
      manualId: 'a',
      manual: { a: { at, ml: 300, createdAt: 'SERVER_TIME', createdBy: 'user_nurse' } },
    });
    expect(options.mergeFields).toEqual([
      'manual.a.at',
      'manual.a.ml',
      'manual.a.createdAt',
      'manual.a.createdBy',
      'manualId',
      'encounterId',
      'updatedAt',
      'updatedBy',
    ]);
  });

  it('changes nothing when what it repeats did arrive', async () => {
    inServer({ a: entry });
    expect(await addManualDiuresis('900402', { id: 'a', at, ml: 300 }, adapter)).toHaveLength(1);
    inServer({ a: { ...entry, voidedAt: 'T', voidedBy: 'user_admin' } });
    expect(await voidManualDiuresis('900402', 'a', adapter)).toMatchObject([{ isVoided: true }]);
    expect(set).not.toHaveBeenCalled();
  });

  it('voids without erasing, and says when it could not', async () => {
    inServer({ a: entry });
    expect(await voidManualDiuresis('900403', 'a', adapter)).toMatchObject([{ isVoided: true }]);
    expect(set.mock.calls[0]![1].manual).toEqual({
      a: { voidedAt: 'SERVER_TIME', voidedBy: 'user_nurse' },
    });
    firestore.runTransaction.mockRejectedValue(new Error('unavailable'));
    await expect(voidManualDiuresis('900403', 'a', adapter)).rejects.toThrow('unavailable');
  });

  it('joins two readings in any order without bringing back a voided one', () => {
    const a = { id: 'a', at, ml: 300, isVoided: false };
    const gone = { ...a, isVoided: true };
    expect(mergeManualDiuresis([a], [gone])).toEqual([gone]);
    expect(mergeManualDiuresis([gone], [a])).toEqual([gone]);
  });
});
