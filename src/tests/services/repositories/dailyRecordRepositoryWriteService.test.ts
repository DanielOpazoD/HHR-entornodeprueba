import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './dailyRecordWriteServiceTestSupport';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import {
  save,
  saveDetailed,
  updatePartial,
  updatePartialDetailed,
} from '@/services/repositories/dailyRecordRepositoryWriteService';
import {
  setFirestoreEnabled,
  setFirestoreSyncState,
} from '@/services/repositories/repositoryConfig';
import {
  admitLocalRecords,
  getRecordForDateStrict as getRecordFromIndexedDB,
  saveRecordStrict as saveToIndexedDB,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import { getRecordFromFirestoreDetailed } from '@/services/storage/firestore/firestoreRecordQueries';
import {
  saveRecordToFirestore,
  updateRecordPartial as updateRecordPartialToFirestore,
} from '@/services/storage/firestore/firestoreRecordWrites';
import {
  buildPatient,
  buildRecord,
} from '@/tests/services/repositories/dailyRecordRepositoryWriteServiceFixtures';
import { restoreConsole, suppressConsole } from '@/tests/utils/consoleTestUtils';

const expectSyncContract = (expectedVersion: string, changedPaths: string[]) =>
  expect.objectContaining({
    allowDeltaResponse: true,
    syncContract: expect.objectContaining({
      expectedVersion,
      changedPaths,
      recordRevision: expect.any(String),
    }),
  });

describe('dailyRecordRepositoryWriteService online-first writes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setFirestoreEnabled(true);
  });

  afterEach(() => {
    setFirestoreEnabled(true);
  });

  it('blocks a full save without writing IndexedDB after a network remote failure', async () => {
    const networkError = Object.assign(new Error('Network timeout'), { code: 'unavailable' });
    vi.mocked(saveRecordToFirestore).mockRejectedValueOnce(networkError);

    const record = buildRecord('2026-02-19');
    const result = await saveDetailed(record, undefined, {
      authoringSession: captureAuthoringSession(),
    });

    expect(result).toMatchObject({
      savedHere: false,
      state: 'not_saved',
      reason: 'blocked',
      blockingError: networkError,
      userSafeMessage:
        'Sin conexión con el servidor. El cambio no se guardó; reintenta cuando vuelva la red.',
    });
    expect(saveToIndexedDB).not.toHaveBeenCalled();
  });

  it('blocks a full save when Firestore is disabled without manual_override, and saves locally only in manual_override', async () => {
    setFirestoreEnabled(false);
    const blocked = await saveDetailed(buildRecord('2026-02-20'), undefined, {
      authoringSession: captureAuthoringSession(),
    });
    expect(blocked).toMatchObject({ savedHere: false, state: 'not_saved', reason: 'blocked' });
    expect(saveRecordToFirestore).not.toHaveBeenCalled();
    expect(saveToIndexedDB).not.toHaveBeenCalled();

    setFirestoreSyncState({ mode: 'local_only', reason: 'manual_override' });
    const localOnly = await saveDetailed(buildRecord('2026-02-20'), undefined, {
      authoringSession: captureAuthoringSession(),
    });
    expect(localOnly).toMatchObject({ savedHere: true, state: 'local', cause: 'stored' });
    expect(saveRecordToFirestore).not.toHaveBeenCalled();
    expect(saveToIndexedDB).toHaveBeenCalledWith(expect.objectContaining({ date: '2026-02-20' }));
  });

  it('blocks full save when admissionDate falls outside the first-seen window', async () => {
    const record = buildRecord('2026-03-05');
    record.beds = {
      R1: {
        ...buildPatient('R1', 'Paciente Invalido'),
        firstSeenDate: '2026-03-05',
        admissionDate: '2026-02-15',
      },
    };

    const result = await saveDetailed(record, undefined, {
      authoringSession: captureAuthoringSession(),
    });

    expect(result).toMatchObject({ state: 'not_saved', reason: 'blocked' });
    expect(saveToIndexedDB).not.toHaveBeenCalled();
  });

  it('blocks a partial update without writing IndexedDB after a remote network failure', async () => {
    const existing = buildRecord('2026-02-18');
    existing.beds = {
      R1: buildPatient('R1', 'Paciente Anterior'),
    };
    const networkError = Object.assign(new Error('Network unavailable'), { code: 'unavailable' });

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(existing);
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(networkError);

    await expect(
      updatePartial(
        '2026-02-18',
        {
          'beds.R1.patientName': 'Paciente Nuevo',
        },
        { authoringSession: captureAuthoringSession() }
      )
    ).rejects.toBe(networkError);

    expect(saveToIndexedDB).not.toHaveBeenCalled();
  });

  it('returns blocked outcome when partial update has no local record', async () => {
    const consoleSpies = suppressConsole(['warn']);
    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(null);

    try {
      const result = await updatePartialDetailed(
        '2026-02-18',
        {
          'beds.R1.patientName': 'Paciente Nuevo',
        },
        { authoringSession: captureAuthoringSession() }
      );

      expect(result).toMatchObject({ state: 'not_saved', reason: 'blocked' });
      expect(result.savedHere).toBe(false);
    } finally {
      restoreConsole(consoleSpies);
    }
  });

  it('throws from legacy updatePartial when the detailed partial outcome is blocked', async () => {
    const consoleSpies = suppressConsole(['warn']);
    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(null);

    try {
      await expect(
        updatePartial(
          '2026-02-18',
          {
            'beds.R1.patientName': 'Paciente Nuevo',
          },
          { authoringSession: captureAuthoringSession() }
        )
      ).rejects.toThrow('No se encontró un registro local válido para aplicar el cambio.');
    } finally {
      restoreConsole(consoleSpies);
    }
  });

  it('hydrates a remote base record before partial update when local cache is missing', async () => {
    const remote = buildRecord('2026-02-18');
    remote.lastUpdated = '2026-02-18T09:00:00.000Z';
    remote.beds = {
      R2: buildPatient('R2', 'Paciente Remoto'),
    };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(null);
    vi.mocked(getRecordFromFirestoreDetailed).mockResolvedValueOnce({
      status: 'resolved',
      serverConfirmed: true,
      record: remote,
    });

    const result = await updatePartialDetailed(
      '2026-02-18',
      {
        'beds.R2.patientName': 'Paciente Nuevo',
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(result.state).toBe('confirmed');
    expect(result.savedHere).toBe(true);
    expect(admitLocalRecords).toHaveBeenCalledWith([
      expect.objectContaining({
        record: expect.objectContaining({ date: remote.date, lastUpdated: remote.lastUpdated }),
        remoteRecord: expect.objectContaining({ date: remote.date }),
        expectedBase: { kind: 'stored', record: null },
      }),
    ]);
    expect(updateRecordPartialToFirestore).toHaveBeenCalledWith(
      '2026-02-18',
      expect.objectContaining({
        'beds.R2.patientName': 'Paciente Nuevo',
      }),
      '2026-02-18T09:00:00.000Z',
      expectSyncContract('2026-02-18T09:00:00.000Z', ['beds.R2.patientName'])
    );
    expect(saveToIndexedDB).toHaveBeenCalledWith(
      expect.objectContaining({
        date: '2026-02-18',
        beds: expect.objectContaining({
          R2: expect.objectContaining({ patientName: 'Paciente Nuevo' }),
        }),
      })
    );
  });

  it('blocks partial admissionDate edits after the first observed day', async () => {
    const current = buildRecord('2026-03-05');
    current.beds = {
      R1: {
        ...buildPatient('R1', 'Paciente Persistido'),
        firstSeenDate: '2026-03-01',
        admissionDate: '2026-03-01',
      },
    };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);

    const result = await updatePartialDetailed(
      '2026-03-05',
      {
        'beds.R1.admissionDate': '2026-03-02',
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(result).toMatchObject({ state: 'not_saved', reason: 'blocked' });
    expect(saveToIndexedDB).not.toHaveBeenCalled();
    expect(updateRecordPartialToFirestore).not.toHaveBeenCalled();
  });

  it('allows unrelated bed edits when an existing episode already has a suspicious admissionDate', async () => {
    const current = buildRecord('2026-05-08');
    current.beds = {
      NEO1: {
        ...buildPatient('NEO1', 'Nadufo Hisabufe Mimasuve'),
        rut: '10.000.137-3',
        firstSeenDate: '2026-05-08',
        admissionDate: '2026-05-01',
      },
      R4: {
        ...buildPatient('R4', ''),
        rut: '',
        firstSeenDate: undefined,
        admissionDate: '',
      },
    };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);

    const result = await updatePartialDetailed(
      '2026-05-08',
      {
        'beds.R4.patientName': 'Paciente Nuevo',
        'beds.R4.rut': '22.222.222-2',
        'beds.R4.firstSeenDate': '2026-05-08',
        'beds.R4.admissionDate': '2026-05-08',
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(result.state).toBe('confirmed');
    expect(updateRecordPartialToFirestore).toHaveBeenCalledWith(
      '2026-05-08',
      expect.objectContaining({
        'beds.R4.patientName': 'Paciente Nuevo',
        'beds.R4.rut': '22.222.222-2',
      }),
      current.lastUpdated,
      expectSyncContract(current.lastUpdated, [
        'beds.R4.patientName',
        'beds.R4.rut',
        'beds.R4.firstSeenDate',
        'beds.R4.admissionDate',
      ])
    );
  });

  it('persists explicit firstSeenDate clearing when a stale episode bed is emptied', async () => {
    const current = buildRecord('2026-05-08');
    current.beds = {
      R2: {
        ...buildPatient('R2', 'Degaro S Doliceg'),
        rut: '17.752.753-K',
        firstSeenDate: '2026-05-03',
        admissionDate: '2026-05-01',
        location: 'R2',
      },
    };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);

    const result = await updatePartialDetailed(
      '2026-05-08',
      {
        'beds.R2': {
          bedId: 'R2',
          patientName: '',
          rut: '',
          firstSeenDate: '',
          admissionDate: '',
          admissionTime: '',
          location: 'R2',
        },
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(result.state).toBe('confirmed');
    expect(updateRecordPartialToFirestore).toHaveBeenCalledWith(
      '2026-05-08',
      expect.objectContaining({
        'beds.R2': expect.objectContaining({
          patientName: '',
          rut: '',
          firstSeenDate: '',
          admissionDate: '',
        }),
      }),
      current.lastUpdated,
      expectSyncContract(current.lastUpdated, ['beds.R2'])
    );
  });

  it('rejects save and leaves IndexedDB untouched when Firestore rejects with permission-denied', async () => {
    vi.mocked(saveRecordToFirestore).mockRejectedValueOnce(
      Object.assign(new Error('Missing or insufficient permissions'), {
        code: 'permission-denied',
      })
    );

    await expect(
      save(buildRecord('2026-02-17'), undefined, {
        authoringSession: captureAuthoringSession(),
      })
    ).rejects.toThrow('Missing or insufficient permissions');

    expect(saveToIndexedDB).not.toHaveBeenCalled();
  });

  it('passes local lastUpdated as concurrency base for partial remote update', async () => {
    const current = buildRecord('2026-02-13');
    current.lastUpdated = '2026-02-13T08:00:00.000Z';
    current.beds = { R1: buildPatient('R1', 'Paciente local') };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);

    await updatePartial(
      '2026-02-13',
      {
        'beds.R1.patientName': 'Paciente remoto seguro',
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(updateRecordPartialToFirestore).toHaveBeenCalledWith(
      '2026-02-13',
      expect.any(Object),
      '2026-02-13T08:00:00.000Z',
      expectSyncContract('2026-02-13T08:00:00.000Z', ['beds.R1.patientName'])
    );
  });

  it('preserves a valid persisted dateTimestamp during partial updates before the remote write', async () => {
    const current = buildRecord('2026-02-11');
    current.dateTimestamp = Date.parse('2026-02-11T00:00:00.000Z');
    current.beds = { R1: buildPatient('R1', 'Paciente local') };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);

    await updatePartial(
      '2026-02-11',
      {
        medicalHandoffNovedades: 'Nota especialista',
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(updateRecordPartialToFirestore).toHaveBeenCalledWith(
      '2026-02-11',
      expect.objectContaining({
        medicalHandoffNovedades: 'Nota especialista',
        dateTimestamp: Date.parse('2026-02-11T00:00:00.000Z'),
      }),
      current.lastUpdated,
      expectSyncContract(current.lastUpdated, ['medicalHandoffNovedades'])
    );
  });

  it('keeps dateTimestamp in partial remote patches to repair legacy Firestore records', async () => {
    const current = buildRecord('2026-02-10');
    current.dateTimestamp = Date.parse('2026-02-10T00:00:00Z');
    current.beds = { R1: buildPatient('R1', 'Paciente local') };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);

    await updatePartial(
      '2026-02-10',
      {
        'beds.R1.patientName': 'Paciente actualizado',
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(updateRecordPartialToFirestore).toHaveBeenCalledWith(
      '2026-02-10',
      expect.objectContaining({
        'beds.R1.patientName': 'Paciente actualizado',
        dateTimestamp: Date.parse('2026-02-10T00:00:00Z'),
      }),
      current.lastUpdated,
      expectSyncContract(current.lastUpdated, ['beds.R1.patientName'])
    );
  });

  it('adds clinical crib fhir patch when nested crib data changes', async () => {
    const current = buildRecord('2026-02-12');
    current.beds = {
      R1: {
        ...buildPatient('R1', 'Madre'),
        clinicalCrib: buildPatient('C1', 'Recien nacido'),
      },
    };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);

    await updatePartial(
      '2026-02-12',
      {
        'beds.R1.clinicalCrib.patientName': 'Recien nacido actualizado',
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(updateRecordPartialToFirestore).toHaveBeenCalledWith(
      '2026-02-12',
      expect.objectContaining({
        'beds.R1.clinicalCrib.patientName': 'Recien nacido actualizado',
      }),
      current.lastUpdated,
      expectSyncContract(current.lastUpdated, ['beds.R1.clinicalCrib.patientName'])
    );
  });
});
