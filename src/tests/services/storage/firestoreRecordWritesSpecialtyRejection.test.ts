import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockCallable as mockAuthorityCallable,
  mockEnsureUserRoleClaim,
  mockGetCurrentUser,
  mockHttpsCallable,
  mockResolveFirebaseUserRole,
} from './firestoreRecordWritesTestSupport';
import { getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { updateRecordPartial } from '@/services/storage/firestore/firestoreRecordWrites';

describe('protected specialty rejection routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentUser.mockReturnValue(null);
    mockResolveFirebaseUserRole.mockResolvedValue(null);
    mockEnsureUserRoleClaim.mockResolvedValue(undefined);
    mockHttpsCallable.mockReturnValue(mockAuthorityCallable);
    mockAuthorityCallable.mockResolvedValue({ data: { success: true } });
    vi.mocked(getDoc).mockResolvedValue({
      exists: () => true,
      data: () => ({ schemaVersion: 2, clinicalBatchMode: 'enforced' }),
    } as never);
  });

  it.each(['functions/permission-denied', 'permission-denied', 'functions/not-found', 'not-found'])(
    'preserves the guarded rejection for %s without retrying a legacy patch',
    async code => {
      const error = Object.assign(new Error('Rejected guarded specialty'), { code });
      mockAuthorityCallable.mockRejectedValue(error);
      const specialtyIntent = {
        kind: 'manual' as const,
        bedId: 'R1',
        target: 'bed' as const,
        episodeId: 'synthetic-episode-r1',
        value: 'Cirugía',
        expectedDecisionId: null,
      };

      await expect(
        updateRecordPartial(
          '2026-03-14',
          { 'beds.R1.specialty': 'Cirugía' },
          '2026-03-14T10:00:00.000Z',
          { specialtyIntent }
        )
      ).rejects.toBe(error);

      expect(mockAuthorityCallable).toHaveBeenCalledTimes(1);
      expect(mockAuthorityCallable).toHaveBeenCalledWith(
        expect.objectContaining({ specialtyIntent, mode: 'enforced' })
      );
      expect(mockEnsureUserRoleClaim).not.toHaveBeenCalled();
      expect(updateDoc).not.toHaveBeenCalled();
      expect(setDoc).not.toHaveBeenCalled();
    }
  );
});
