import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncIncidentDraft } from '@/types/domain/syncIncident';

const mocks = vi.hoisted(() => ({
  collection: vi.fn((_db: unknown, path: string) => ({ path })),
  doc: vi.fn((_db: unknown, path: string, id: string) => ({ path, id })),
  getDocs: vi.fn(),
  limit: vi.fn((n: number) => ({ type: 'limit', n })),
  orderBy: vi.fn((field: string, dir: string) => ({ type: 'orderBy', field, dir })),
  query: vi.fn((ref: unknown, ...constraints: unknown[]) => ({ ref, constraints })),
  serverTimestamp: vi.fn(() => ({ __serverTimestamp: true })),
  setDoc: vi.fn(),
  startAfter: vi.fn((cursor: unknown) => ({ type: 'startAfter', cursor })),
  where: vi.fn((field: string, op: string, value: unknown) => ({
    type: 'where',
    field,
    op,
    value,
  })),
}));

vi.mock('firebase/firestore', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return { ...actual, ...mocks };
});

import {
  listSyncIncidents,
  listSyncIncidentsPage,
  recordSyncIncidents,
} from '@/services/admin/syncIncidentService';

const sampleDraft: SyncIncidentDraft = {
  incidentId: 'si_0123456789abcdef',
  runId: 'run-1',
  censusDate: '2026-12-28',
  code: 'principal-bed-collision',
  outcome: 'blocked',
  bedId: 'H5C1',
  bedType: 'Media',
  patients: [
    {
      role: 'current',
      clinicalEpisodeId: 'ep_1',
      patientName: 'Paciente Uno',
      rut: '11.111.111-1',
      diagnosis: 'Neumonía',
      admissionDate: '2026-12-20',
    },
  ],
  resolvesId: null,
};

const makeAdapter = (
  uid: string | null = 'user_nurse',
  ready: Promise<unknown> = Promise.resolve()
) =>
  ({
    readyFirestore: ready,
    getDb: () => ({ __db: true }),
    getAuth: () => ({ currentUser: uid ? { uid } : null }),
  }) as never;

const makeRuntime = (ready: Promise<unknown> = Promise.resolve()) =>
  ({
    ready,
    getDb: () => ({ __db: true }),
  }) as never;

describe('syncIncidentService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('writes append-only incidents with serverTimestamp and actorUid', async () => {
    mocks.setDoc.mockResolvedValueOnce(undefined);

    const result = await recordSyncIncidents([sampleDraft], makeAdapter('nurse_uid'));

    expect(result).toEqual({ recorded: 1, alreadyRecorded: 0, denied: 0, failed: 0 });
    expect(mocks.doc).toHaveBeenCalledWith(
      { __db: true },
      expect.stringMatching(/\/syncIncidents$/),
      'si_0123456789abcdef'
    );
    expect(mocks.setDoc).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'si_0123456789abcdef' }),
      expect.objectContaining({
        runId: 'run-1',
        censusDate: '2026-12-28',
        occurredAt: { __serverTimestamp: true },
        actorUid: 'nurse_uid',
        code: 'principal-bed-collision',
        outcome: 'blocked',
        bedId: 'H5C1',
        bedType: 'Media',
        resolvesId: null,
      })
    );
  });

  it('separates confirmed already-exists from unconfirmed permission-denied without throwing', async () => {
    mocks.setDoc
      .mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }))
      .mockRejectedValueOnce(Object.assign(new Error('exists'), { code: 'already-exists' }));

    const result = await recordSyncIncidents(
      [sampleDraft, { ...sampleDraft, incidentId: 'si_fedcba9876543210' }],
      makeAdapter('nurse_uid')
    );

    expect(result).toEqual({ recorded: 0, alreadyRecorded: 1, denied: 1, failed: 0 });
  });

  it('never throws when unauthenticated, offline, or Firestore fails', async () => {
    const noAuth = await recordSyncIncidents([sampleDraft], makeAdapter(null));
    expect(noAuth).toEqual({ recorded: 0, alreadyRecorded: 0, denied: 0, failed: 1 });

    const notReady = await recordSyncIncidents(
      [sampleDraft],
      makeAdapter('nurse_uid', Promise.reject(new Error('offline')))
    );
    expect(notReady).toEqual({ recorded: 0, alreadyRecorded: 0, denied: 0, failed: 1 });

    mocks.setDoc.mockRejectedValueOnce(
      Object.assign(new Error('unavailable'), { code: 'unavailable' })
    );
    const unavailable = await recordSyncIncidents([sampleDraft], makeAdapter('nurse_uid'));
    expect(unavailable).toEqual({ recorded: 0, alreadyRecorded: 0, denied: 0, failed: 1 });
  });

  it('paginates across multiple 250-doc pages before filtering and sorting', async () => {
    const page1Docs = Array.from({ length: 250 }, (_, idx) => ({
      id: `si_${String(idx).padStart(16, '0')}`,
      data: () => ({
        runId: `run-${idx}`,
        censusDate: '2026-12-27',
        occurredAt: { toDate: () => new Date('2026-12-27T10:00:00.000Z') },
        actorUid: 'nurse_1',
        code: 'occupied-local-bed',
        outcome: 'blocked',
        bedId: 'H2C1',
        bedType: 'MEDIA',
        patients: [],
        resolvesId: null,
      }),
    }));
    const page2Docs = [
      {
        id: 'si_2222222222222222',
        data: () => ({
          runId: 'run-new',
          censusDate: '2026-12-28',
          occurredAt: { toDate: () => new Date('2026-12-28T14:00:00.000Z') },
          actorUid: 'nurse_2',
          code: 'principal-bed-collision',
          outcome: 'blocked',
          bedId: 'H5C1',
          bedType: 'MEDIA',
          patients: [sampleDraft.patients[0]],
          resolvesId: null,
        }),
      },
    ];
    mocks.getDocs
      .mockResolvedValueOnce({ docs: page1Docs })
      .mockResolvedValueOnce({ docs: page2Docs });

    const result = await listSyncIncidentsPage(
      {
        fromDate: '2026-12-27',
        toDate: '2026-12-28',
        code: 'principal-bed-collision',
        outcome: 'blocked',
      },
      makeRuntime()
    );

    expect(mocks.getDocs).toHaveBeenCalledTimes(2);
    expect(mocks.startAfter).toHaveBeenCalledWith(page1Docs[249]);
    expect(mocks.orderBy).toHaveBeenCalledWith('censusDate', 'desc');
    expect(result.truncated).toBe(false);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe('si_2222222222222222');
  });

  it('lists, filters, and sorts incidents newest-first using single-field orderBy', async () => {
    mocks.getDocs.mockResolvedValueOnce({
      docs: [
        {
          id: 'si_1111111111111111',
          data: () => ({
            runId: 'run-old',
            censusDate: '2026-12-27',
            occurredAt: { toDate: () => new Date('2026-12-27T10:00:00.000Z') },
            actorUid: 'nurse_1',
            code: 'occupied-local-bed',
            outcome: 'blocked',
            bedId: 'H2C1',
            bedType: 'Media',
            patients: [],
            resolvesId: null,
          }),
        },
        {
          id: 'si_2222222222222222',
          data: () => ({
            runId: 'run-new',
            censusDate: '2026-12-28',
            occurredAt: { toDate: () => new Date('2026-12-28T14:00:00.000Z') },
            actorUid: 'nurse_2',
            code: 'principal-bed-collision',
            outcome: 'blocked',
            bedId: 'H5C1',
            bedType: 'Media',
            patients: [sampleDraft.patients[0]],
            resolvesId: null,
          }),
        },
      ],
    });

    const items = await listSyncIncidents(
      {
        fromDate: '2026-12-27',
        toDate: '2026-12-28',
        code: 'principal-bed-collision',
        outcome: 'blocked',
      },
      makeRuntime()
    );

    expect(mocks.orderBy).toHaveBeenCalledWith('censusDate', 'desc');
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('si_2222222222222222');
    expect(items[0].occurredAt).toBe('2026-12-28T14:00:00.000Z');
  });

  it('propagates Firestore read errors instead of returning an empty list', async () => {
    mocks.getDocs.mockRejectedValueOnce(new Error('permission-denied'));

    await expect(listSyncIncidents({}, makeRuntime())).rejects.toThrow('permission-denied');
  });
});
