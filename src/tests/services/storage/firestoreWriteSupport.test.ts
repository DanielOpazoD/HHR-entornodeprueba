import { setActiveHospitalId } from '@/constants/activeHospital';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('firebase/firestore', () => ({
  doc: (...args: unknown[]) => ({ kind: 'doc', args }),
}));

vi.mock('@/services/storage/firestore/firestoreServiceRuntime', () => ({
  defaultFirestoreServiceRuntime: { getDb: () => ({ kind: 'db' }) },
}));

import { createDeletedRecordRef } from '@/services/storage/firestore/firestoreWriteSupport';

beforeEach(() => {
  setActiveHospitalId('hospital-1');
});
afterEach(() => {
  setActiveHospitalId('hanga_roa');
});

describe('firestoreWriteSupport', () => {
  it('builds the trash reference for a deleted day', () => {
    expect(createDeletedRecordRef('2026-03-23')).toEqual(expect.objectContaining({ kind: 'doc' }));
  });
});
