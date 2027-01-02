import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseConfigRuntimeAdapter } from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import type { FluidBalanceRecord } from '@/types/domain/patient';

const firestore = vi.hoisted(() => ({
  doc: vi.fn((_db: unknown, path: string, id: string) => ({ path: `${path}/${id}` })),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  serverTimestamp: vi.fn(() => 'SERVER_TIME'),
}));
vi.mock('firebase/firestore', async importOriginal => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  ...firestore,
}));

import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import {
  extendWithSavedDays,
  groupCompleteFluidDays,
  readingFromSavedDays,
  readSavedFluidBalance,
  saveFluidBalanceReading,
  savePatientWeight,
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
  savedAt: new Date('2026-03-10T15:30:00Z'),
  weightKg: null,
  ...over,
});
const saved = (data: Record<string, unknown> | null) =>
  firestore.getDoc.mockResolvedValue({ exists: () => data !== null, data: () => data });

describe('days of a balance read', () => {
  const records = [urine('2026-03-09T10:00', 1), urine('2026-03-11T02:00', 2)];
  const days = (now: string) =>
    groupCompleteFluidDays({ records, windowStart: '2026-03-08' }, '2026-03-10', new Date(now));

  it('keeps every whole day, also the ones without records', () => {
    expect(days('2026-04-01T12:00:00Z')).toEqual({
      '2026-03-08': [],
      '2026-03-09': [records[0]],
      '2026-03-10': [],
    });
  });

  it('takes the small hours of the next day while they are the present', () => {
    // 03:00 and 19:00 of the 11th in Rapa Nui, UTC-5 in March.
    expect(days('2026-03-11T08:00:00Z')['2026-03-11']).toEqual([records[1]]);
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
      stored({ days: { '2026-03-04': [lost], '2026-03-06': [old], '2026-03-07': [] } })
    );
    expect(extended).toMatchObject({ windowStart: '2026-03-06', records: [old, records[0]] });
    expect(extendWithSavedDays(live, stored({ days: { '2026-03-06': [old] } }))).toBe(live);
  });

  it('reads the saved days up to the moment they were known', () => {
    const at = (censusDate: string, savedAt: string) =>
      readingFromSavedDays(
        stored({
          savedAt: new Date(savedAt),
          days: { '2026-03-09': [records[0]!], '2026-03-10': [], '2026-03-15': [records[1]!] },
        }),
        censusDate
      );
    expect(at('2026-03-10', '2026-03-10T15:30:00Z')).toMatchObject({
      windowStart: '2026-03-09',
      records: [records[0]],
      readUntil: Date.parse('2026-03-10T10:30:00Z'),
    });
    expect(at('2026-03-10', '2026-03-20T15:30:00Z')?.readUntil).toBe(
      Date.parse('2026-03-11T00:00:00Z')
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
    saved({ days: { '2026-03-08': [], '2026-03-10': [] }, unread: 0 });
    await save('900301');
    expect(firestore.setDoc).toHaveBeenCalledExactlyOnceWith(
      { path: expect.stringMatching(/\/fluidBalances\/900301$/) },
      {
        encounterId: '900301',
        days: { '2026-03-09': [RECORD] },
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
    expect(firestore.setDoc.mock.calls[1]![1]).toMatchObject({ days: { '2026-03-09': [] } });
  });

  it('opens no document for a stay without balance and writes nothing it could not compare', async () => {
    saved(null);
    await save('900302', reading([]));
    firestore.getDoc.mockRejectedValue(new Error('permission-denied'));
    await expect(save('900303')).rejects.toThrow('permission-denied');
    expect(firestore.setDoc).not.toHaveBeenCalled();
  });

  it('remembers the unreadable entries of the days a shorter read did not see', async () => {
    saved({ days: { '2026-03-01': [] }, unread: 2 });
    await save('900304');
    expect(firestore.setDoc.mock.calls[0]![1]).toMatchObject({ unread: 2 });
  });

  it('leaves out a saved day it cannot read whole and answers even if Firestore does not', async () => {
    saved({ days: { '2026-03-09': [RECORD, { ml: 'x' }], '2026-03-10': [RECORD] }, weightKg: 70 });
    expect(await readSavedFluidBalance('900305', adapter)).toMatchObject({
      days: { '2026-03-10': [RECORD] },
      weightKg: 70,
      savedAt: null,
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
