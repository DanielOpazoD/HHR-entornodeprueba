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

describe('firestoreRecordWrites intentional bed clear routing', () => {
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

  it('routes an intentional clear as one atomic whole-bed replacement', async () => {
    mockGetCurrentUser.mockReturnValue({
      uid: 'nurse-1',
      email: 'nurse@example.com',
      isAnonymous: false,
    });
    const emptyBed = {
      bedId: 'R1',
      patientName: '',
      rut: '',
      pathology: '',
      admissionDate: '',
      admissionTime: '',
      clinicalEpisodeId: '',
      isBlocked: false,
    };

    await updateRecordPartial(
      '2026-03-14',
      {
        'beds.R1': emptyBed,
        dateTimestamp: 1773446400000,
      } as never,
      '2026-03-14T10:00:00.000Z',
      {
        intentionalBedClear: {
          bedId: 'R1',
          confirmedLastUpdated: '2026-03-14T10:00:00.000Z',
          confirmedOccupant: {
            clinicalEpisodeId: 'ep-r1',
            patientName: 'Paciente Uno',
          },
        },
        syncContract: {
          expectedVersion: '2026-03-14T10:00:00.000Z',
          changedPaths: ['beds.R1'],
          mutationId: 'mutation-clear-r1',
          clientId: 'client-1',
          tabId: 'tab-1',
        },
      }
    );

    expect(mockAuthorityCallable).toHaveBeenCalledWith(
      expect.objectContaining({
        date: '2026-03-14',
        expectedLastUpdated: '2026-03-14T10:00:00.000Z',
        intentionalBedClear: {
          bedId: 'R1',
          confirmedLastUpdated: '2026-03-14T10:00:00.000Z',
          confirmedOccupant: {
            clinicalEpisodeId: 'ep-r1',
            patientName: 'Paciente Uno',
          },
        },
        patch: { 'beds.R1': emptyBed },
        syncContract: expect.objectContaining({
          changedPaths: ['beds.R1'],
          mutationId: 'mutation-clear-r1',
        }),
      })
    );
    expect(updateDoc).not.toHaveBeenCalled();
    expect(updateRecordPartiallyAtomically).not.toHaveBeenCalled();
  });

  it('routes an intentional clinical crib clear without replacing the parent bed', async () => {
    mockGetCurrentUser.mockReturnValue({
      uid: 'nurse-1',
      email: 'nurse@example.com',
      isAnonymous: false,
    });

    await updateRecordPartial(
      '2026-03-14',
      { 'beds.R1.clinicalCrib': null } as never,
      '2026-03-14T10:00:00.000Z',
      {
        intentionalBedClear: {
          bedId: 'R1',
          target: 'clinicalCrib',
          confirmedLastUpdated: '2026-03-14T10:00:00.000Z',
          confirmedOccupant: {
            clinicalEpisodeId: 'crib-ep-r1',
            patientName: 'RN Uno',
          },
        },
        syncContract: {
          expectedVersion: '2026-03-14T10:00:00.000Z',
          changedPaths: ['beds.R1.clinicalCrib'],
          mutationId: 'mutation-clear-r1-crib',
          clientId: 'client-1',
          tabId: 'tab-1',
        },
      }
    );

    expect(mockAuthorityCallable).toHaveBeenCalledWith(
      expect.objectContaining({
        intentionalBedClear: expect.objectContaining({
          bedId: 'R1',
          target: 'clinicalCrib',
        }),
        patch: { 'beds.R1.clinicalCrib': null },
      })
    );
    expect(updateDoc).not.toHaveBeenCalled();
    expect(updateRecordPartiallyAtomically).not.toHaveBeenCalled();
  });

  it('rejects an intentional clear whose declared bed does not match the whole-bed patch', async () => {
    await expect(
      updateRecordPartial(
        '2026-03-14',
        {
          'beds.R2': {
            bedId: 'R2',
            patientName: '',
            rut: '',
          },
        } as never,
        '2026-03-14T10:00:00.000Z',
        {
          intentionalBedClear: {
            bedId: 'R1',
            confirmedLastUpdated: '2026-03-14T10:00:00.000Z',
            confirmedOccupant: { patientName: 'Paciente Uno', admissionDate: '2026-03-14' },
          },
        }
      )
    ).rejects.toThrow('únicamente una cama completa');

    expect(mockAuthorityCallable).not.toHaveBeenCalled();
    expect(updateDoc).not.toHaveBeenCalled();
  });

  it('rejects an intentional clear instead of silently dropping another requested mutation', async () => {
    await expect(
      updateRecordPartial(
        '2026-03-14',
        {
          'beds.R1': {
            bedId: 'R1',
            patientName: '',
            rut: '',
          },
          'beds.R2.status': 'Estable',
        } as never,
        '2026-03-14T10:00:00.000Z',
        {
          intentionalBedClear: {
            bedId: 'R1',
            confirmedLastUpdated: '2026-03-14T10:00:00.000Z',
            confirmedOccupant: { patientName: 'Paciente Uno', admissionDate: '2026-03-14' },
          },
        }
      )
    ).rejects.toThrow('únicamente una cama completa');

    expect(mockAuthorityCallable).not.toHaveBeenCalled();
    expect(updateDoc).not.toHaveBeenCalled();
  });
});
