import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  mockCallable as mockAuthorityCallable,
  mockEnsureUserRoleClaim,
  mockGetCurrentUser,
  mockHttpsCallable,
  mockResolveFirebaseUserRole,
} from './firestoreRecordWritesTestSupport';
import { getDoc, updateDoc } from 'firebase/firestore';
import { updateRecordPartial } from '@/services/storage/firestore/firestoreRecordWrites';
import { updateRecordPartiallyAtomically } from '@/services/storage/firestore/firestoreWriteSupport';

describe('firestoreRecordWrites authority fallback routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentUser.mockReturnValue(null);
    mockResolveFirebaseUserRole.mockResolvedValue(null);
    mockEnsureUserRoleClaim.mockResolvedValue(undefined);
    mockHttpsCallable.mockReturnValue(mockAuthorityCallable);
    mockAuthorityCallable.mockResolvedValue({ data: { success: true } });
    vi.mocked(getDoc).mockResolvedValue({ exists: () => true, data: () => ({}) } as never);
  });

  it('routes structural bed writes through the server', async () => {
    mockGetCurrentUser.mockReturnValue({
      uid: 'nurse-1',
      email: 'nurse@example.com',
      isAnonymous: false,
    });

    await updateRecordPartial(
      '2026-03-14',
      { 'beds.R1.patientName': 'Edición estructural directa' } as never,
      '2026-03-14T10:00:00.000Z'
    );

    expect(mockAuthorityCallable).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'enforced',
        patch: { 'beds.R1.patientName': 'Edición estructural directa' },
      })
    );
    expect(updateDoc).not.toHaveBeenCalled();
    expect(updateRecordPartiallyAtomically).not.toHaveBeenCalled();
  });

  it('fails closed for mixed structural and document updates', async () => {
    mockGetCurrentUser.mockReturnValue({
      uid: 'nurse-1',
      email: 'nurse@example.com',
      isAnonymous: false,
    });

    await expect(
      updateRecordPartial(
        '2026-03-14',
        {
          'beds.R1.patientName': 'Edición estructural directa',
          handoffNovedadesDayShift: 'Cambio de turno directo',
        } as never,
        '2026-03-14T10:00:00.000Z'
      )
    ).rejects.toThrow('debe guardarse por separado');

    expect(mockAuthorityCallable).not.toHaveBeenCalled();
    expect(updateDoc).not.toHaveBeenCalled();
    expect(updateRecordPartiallyAtomically).not.toHaveBeenCalled();
  });

  it('keeps day fields outside the bed tree on the direct Firestore transaction', async () => {
    mockGetCurrentUser.mockReturnValue({
      uid: 'nurse-1',
      email: 'nurse@example.com',
      isAnonymous: false,
    });

    await updateRecordPartial(
      '2026-03-14',
      { handoffNovedadesDayShift: 'Novedad administrativa' } as never,
      '2026-03-14T10:00:00.000Z'
    );

    expect(mockHttpsCallable).not.toHaveBeenCalledWith(
      expect.anything(),
      'patchDailyRecordWithClinicalAuthority'
    );
    expect(mockAuthorityCallable).not.toHaveBeenCalled();
    expect(updateRecordPartiallyAtomically).toHaveBeenCalledExactlyOnceWith(
      { date: '2026-03-14' },
      expect.objectContaining({ handoffNovedadesDayShift: 'Novedad administrativa' }),
      '2026-03-14T10:00:00.000Z',
      expect.any(String),
      'partial update',
      expect.objectContaining({ resolvePlainPatch: expect.any(Function) })
    );
  });
});
