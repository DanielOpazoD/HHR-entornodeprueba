import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MasterPatient } from '@/types/domain/patientMaster';

vi.mock('@/services/firebase-runtime/firebaseConfig', () => ({
  db: {},
}));

vi.mock('@/constants/firestorePaths', () => ({
  getActiveHospitalId: vi.fn(() => 'hanga_roa'),
  HOSPITAL_COLLECTIONS: {
    PATIENTS: 'patients',
  },
}));

vi.mock('firebase/firestore', () => ({
  doc: vi.fn((_db: unknown, path: string, id: string) => ({ __path: path, __id: id })),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  writeBatch: vi.fn(),
  collection: vi.fn((_db: unknown, path: string) => ({ __path: path })),
  query: vi.fn((_base: unknown, ...parts: unknown[]) => ({ __parts: parts })),
  orderBy: vi.fn((_field: string, _direction: string) => ({
    field: _field,
    direction: _direction,
  })),
  limit: vi.fn((count: number) => ({ __limit: count })),
  startAfter: vi.fn((_doc: unknown) => ({ cursor: _doc })),
  getDocs: vi.fn(),
  where: vi.fn((_field: string, _op: string, _value: unknown) => ({ __where: true })),
  arrayUnion: vi.fn((...items: unknown[]) => ({ __arrayUnion: items })),
}));

import * as firestore from 'firebase/firestore';
import { createPatientMasterRepository } from '@/services/repositories/PatientMasterRepository';

describe('PatientMasterRepository transport failures', () => {
  const repository = createPatientMasterRepository({ getDb: () => ({}) as never });
  const failure = new Error('synthetic unavailable');
  const target: MasterPatient = {
    rut: '12.345.678-5',
    fullName: 'Isút Rebolesu Litus',
    createdAt: 1,
    updatedAt: 1,
  };
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects when the patient index read fails at the SDK boundary', async () => {
    vi.mocked(firestore.getDoc).mockImplementation(async ref => {
      if ((ref as unknown as { __id: string }).__id === target.rut) throw failure;
      throw new Error('Unexpected document');
    });
    await expect(repository.getPatientByRut(target.rut)).rejects.toBe(failure);
  });

  it('looks up complete RUTs without scanning names on an exact hit or a confirmed miss', async () => {
    vi.mocked(firestore.getDoc)
      .mockResolvedValueOnce({ exists: () => true, data: () => target } as never)
      .mockResolvedValueOnce({ exists: () => false } as never);
    expect(await repository.searchPatients('12345678-5')).toEqual([target]);
    expect(await repository.searchPatients('11.111.111-1')).toEqual([]);
    expect(firestore.getDocs).not.toHaveBeenCalled();
  });

  it('does not report an absent patient from a cache-only RUT lookup', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValueOnce({
      exists: () => false,
      metadata: { fromCache: true },
    } as never);
    vi.mocked(firestore.getDocs).mockResolvedValue({
      docs: [],
      metadata: { fromCache: true },
    } as never);
    await expect(repository.searchPatients(target.rut)).rejects.toThrow('servidor');
  });

  it('searchPatients still finds a patient by RUT when the direct index read fails', async () => {
    vi.mocked(firestore.getDoc).mockImplementation(async ref => {
      if ((ref as unknown as { __id: string }).__id === target.rut) throw failure;
      throw new Error('Unexpected document');
    });
    vi.mocked(firestore.getDocs).mockImplementation(async q => {
      const parts = (q as unknown as { __parts: Array<{ field?: string }> }).__parts;
      if (parts.some(part => part.field === 'fullName')) return { docs: [] } as never;
      if (parts.some(part => part.field === 'updatedAt'))
        return { docs: [{ data: () => target }] } as never;
      throw new Error('Unexpected query');
    });
    expect(await repository.searchPatients(target.rut)).toEqual([target]);
  });

  it('resolves multi-word name searches via bounded prefix query without triggering a full collection scan', async () => {
    vi.mocked(firestore.getDocs).mockImplementation(async q => {
      const parts = (q as unknown as { __parts: Array<{ field?: string; __limit?: number }> })
        .__parts;
      if (parts.some(part => part.field === 'fullName')) {
        expect(parts.find(part => part.__limit !== undefined)?.__limit).toBe(100);
        return { docs: [{ data: () => target }] } as never;
      }
      throw new Error('Should not fall back to full scan when prefix query matches');
    });

    expect(await repository.searchPatients('isut rebolesu', 20)).toEqual([target]);
    expect(firestore.getDocs).toHaveBeenCalledTimes(1);
  });

  it('rejects an incomplete full scan instead of returning absence', async () => {
    vi.mocked(firestore.getDocs).mockImplementation(async q => {
      const parts = (q as unknown as { __parts: Array<{ cursor?: unknown; field?: string }> })
        .__parts;
      if (parts.some(part => part.field === 'fullName')) return { docs: [] } as never;
      if (parts.some(part => part.cursor)) throw failure;
      if (parts.some(part => part.field === 'updatedAt'))
        return { docs: Array.from({ length: 250 }, () => ({ data: () => target })) } as never;
      throw new Error('Unexpected query');
    });
    await expect(repository.searchPatients('alfa beta')).rejects.toBe(failure);
  });

  it('propagates a failed background commit so an identical save can retry', async () => {
    const commit = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
    vi.mocked(firestore.writeBatch).mockReturnValue({ set: vi.fn(), commit } as never);
    const entries = [{ rut: target.rut, fullName: target.fullName, events: [] }];
    await expect(repository.batchSyncMasterEntries(entries)).rejects.toBe(failure);
    await repository.batchSyncMasterEntries(entries);
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it('keeps the best alphabetical matches even on the last page', async () => {
    const entry = (fullName: string) => ({ data: () => ({ ...target, fullName }) });
    vi.mocked(firestore.getDocs)
      .mockResolvedValueOnce({ docs: [] } as never)
      .mockResolvedValueOnce({
        docs: Array.from({ length: 250 }, (_, i) => entry('Zeta ' + i + ' Apellido')),
      } as never)
      .mockResolvedValueOnce({ docs: [entry('Alfa Apellido')] } as never);
    const hits = await repository.searchPatients('apellido', 2);
    expect(hits.map(p => p.fullName)).toEqual(['Alfa Apellido', 'Zeta 0 Apellido']);
    expect(firestore.getDocs).toHaveBeenCalledTimes(3);
  });

  it('limits single word prefix reads to the requested number of matches', async () => {
    vi.mocked(firestore.getDocs).mockResolvedValueOnce({ docs: [{ data: () => target }] } as never);
    await repository.searchPatients('Isut', 12);
    expect(firestore.limit).toHaveBeenCalledWith(12);
  });

  it('commits consolidated patient master entries in a single writeBatch with arrayUnion', async () => {
    const set = vi.fn();
    const commit = vi.fn().mockResolvedValue(undefined);
    vi.mocked(firestore.writeBatch).mockReturnValue({ set, commit } as never);

    await repository.batchSyncMasterEntries([
      {
        rut: target.rut,
        fullName: target.fullName,
        lastClinicalEpisodeId: '141180',
        events: [
          {
            id: 'ing-1',
            type: 'Ingreso',
            date: '2026-04-10',
            bedName: 'R1',
            diagnosis: 'Dx',
          },
        ],
      },
      {
        rut: target.rut,
        fullName: target.fullName,
        lastDischarge: '2026-04-14',
        events: [
          {
            id: 'egr-1',
            type: 'Egreso',
            date: '2026-04-14',
            bedName: 'R1',
            diagnosis: 'Dx',
          },
        ],
      },
    ]);

    expect(firestore.writeBatch).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledTimes(1);
    expect(set).toHaveBeenCalledWith(
      { __path: 'hospitals/hanga_roa/patients', __id: target.rut },
      expect.objectContaining({
        rut: target.rut,
        fullName: target.fullName,
        lastClinicalEpisodeId: '141180',
        lastDischarge: '2026-04-14',
        hospitalizations: {
          __arrayUnion: [
            expect.objectContaining({ id: 'ing-1', type: 'Ingreso' }),
            expect.objectContaining({ id: 'egr-1', type: 'Egreso' }),
          ],
        },
      }),
      { merge: true }
    );
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('preserves the latest nonempty demographics and groups equivalent document formats', async () => {
    const set = vi.fn();
    vi.mocked(firestore.writeBatch).mockReturnValue({
      set,
      commit: vi.fn().mockResolvedValue(undefined),
    } as never);
    await repository.batchSyncMasterEntries([
      { rut: target.rut, fullName: 'Primero', forecast: 'A', lastClinicalEpisodeId: 'E1' },
      { rut: '123456785', fullName: 'Segundo', forecast: '', lastClinicalEpisodeId: '' },
      { rut: 'P123456785', fullName: 'Otro documento' },
    ]);
    expect(set).toHaveBeenCalledOnce();
    expect(set.mock.calls[0]?.[1]).toMatchObject({
      rut: target.rut,
      fullName: 'Segundo',
      forecast: 'A',
      lastClinicalEpisodeId: 'E1',
    });
  });

  it('rejects an unconfirmed cached snapshot in getPatientsPaginated instead of reporting empty', async () => {
    vi.mocked(firestore.getDocs).mockResolvedValueOnce({
      docs: [],
      metadata: { fromCache: true, hasPendingWrites: false },
    } as never);

    await expect(repository.getPatientsPaginated(30)).rejects.toThrow(/índice de pacientes/i);
  });
});
