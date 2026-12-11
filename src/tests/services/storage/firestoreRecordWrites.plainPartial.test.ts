// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetDoc = vi.hoisted(() => vi.fn());
const mockUpdateRecordPartiallyAtomically = vi.hoisted(() => vi.fn());

vi.mock('firebase/firestore', async importOriginal => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: mockGetDoc,
}));

vi.mock('@/services/storage/firestore/firestoreShared', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreShared')>()),
  getRecordDocRef: vi.fn((date: string) => ({ path: `hospitals/hanga_roa/dailyRecords/${date}` })),
}));

vi.mock('@/services/storage/firestore/firestoreWriteSupport', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/storage/firestore/firestoreWriteSupport')>()),
  updateRecordPartiallyAtomically: mockUpdateRecordPartiallyAtomically,
}));

import { updateRecordPartial } from '@/services/storage/firestore/firestoreRecordWrites';

describe('updateRecordPartial plain-field offline guard and read elimination', () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(navigator, 'onLine');

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mockUpdateRecordPartiallyAtomically.mockResolvedValue({ date: '2026-12-11' });
  });

  afterEach(() => {
    if (originalOnLine) {
      Object.defineProperty(navigator, 'onLine', originalOnLine);
    }
  });

  it('commits online plain-field patches directly inside the atomic transaction without a redundant getDoc read', async () => {
    await updateRecordPartial('2026-12-11', { handoffNovedadesDayShift: 'Sin novedades' });

    expect(mockGetDoc).not.toHaveBeenCalled();
    expect(mockUpdateRecordPartiallyAtomically).toHaveBeenCalledTimes(1);
  });

  it('fails fast with unavailable when navigator.onLine is false without entering the transaction', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });

    await expect(
      updateRecordPartial('2026-12-11', { handoffNovedadesDayShift: 'Edit offline' })
    ).rejects.toMatchObject({ code: 'unavailable' });

    expect(mockGetDoc).not.toHaveBeenCalled();
    expect(mockUpdateRecordPartiallyAtomically).not.toHaveBeenCalled();
  });
});
