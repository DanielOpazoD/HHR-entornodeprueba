import { captureAuthoringSession } from '@/services/session/authoringSession';
import type {
  LocalRecordAdmissionCandidate,
  LocalRecordBase,
} from '@/services/storage/indexeddb/indexedDbRecordService';
/**
 * Multi-tab regression integration tests.
 *
 * Covers the bug class where two tabs of the same app modify the same
 * daily record concurrently, with one holding a stale snapshot. Each
 * test simulates a "Tab A" attempting an operation while "Tab B" has
 * already advanced the remote/local state, and asserts that the
 * system either:
 *   - rejects the stale write with a typed error
 *     (DataRegressionError / VersionMismatchError), OR
 *   - auto-merges into the queue (the legitimate concurrency path),
 *     OR
 *   - blocks field-shrinkage writes so a stale diagnosis snapshot cannot
 *     replace a longer current value.
 *
 * Existing coverage validates each piece in isolation
 * (integrityGuard math, recovery controllers, error→feedback mapping).
 * These specs exercise the integration view: the full updatePartial /
 * saveDetailed path under multi-tab scenarios.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';

vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  captureLocalRecordBase: async (date: string) => ({
    kind: 'stored',
    record: await getRecordFromIndexedDB(date),
  }),
  inspectLocalRecordAdmission: async (_date: string, base: LocalRecordBase) => ({
    status: 'admitted',
    record: base.kind === 'stored' ? base.record : null,
  }),
  admitLocalRecords: vi.fn(async (candidates: readonly LocalRecordAdmissionCandidate[]) =>
    candidates.map(candidate => ({
      date: candidate.record.date,
      status: 'admitted',
      record: candidate.record,
    }))
  ),
  getRecordForDateStrict: vi.fn(),
  saveRecord: vi.fn(),
  saveRecordStrict: vi.fn(record =>
    Promise.resolve({
      ok: true,
      operation: 'save',
      store: 'indexeddb',
      dates: [record.date],
    })
  ),
}));

vi.mock('@/services/storage/firestore/firestoreRecordQueries', () => ({
  getRecordFromFirestoreDetailed: vi
    .fn()
    .mockResolvedValue({ status: 'missing', serverConfirmed: false, record: null }),
  getRecordFromFirestore: vi.fn(),
}));

vi.mock('@/services/storage/firestore/firestoreRecordWrites', () => ({
  saveRecordToFirestore: vi.fn(),
  updateRecordPartial: vi.fn(),
}));

vi.mock('@/services/storage/sync', () => ({
  ackDailyRecordSyncTask: vi.fn().mockResolvedValue(true),
  isRetryableSyncError: vi.fn(() => false),
  queueSyncTask: vi.fn().mockResolvedValue({
    accepted: true,
    mode: 'created',
    pendingTasks: 1,
    maxPendingTasks: 1000,
  }),
  queueDailyRecordSyncTaskWithLocalRecord: vi.fn().mockResolvedValue({
    accepted: true,
    mode: 'created',
    pendingTasks: 1,
    maxPendingTasks: 1000,
  }),
  releaseDailyRecordPreOutboxHold: vi.fn().mockResolvedValue(true),
  renewDailyRecordPreOutboxHold: vi.fn().mockResolvedValue(true),
}));

vi.mock('@/services/repositories/PatientMasterRepository', () => ({
  PatientMasterRepository: {
    batchSyncMasterEntries: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/services/repositories/dailyRecordConflictAutoMergeController', () => ({
  attemptConflictAutoMergeRecovery: vi.fn(),
}));

import * as validationHelper from '@/services/repositories/helpers/validationHelper';
import * as repositoryAuditPort from '@/services/repositories/ports/repositoryAuditPort';
import { dailyRecordWriteLogger } from '@/services/repositories/repositoryLoggers';

import {
  saveDetailed,
  updatePartial,
  updatePartialDetailed,
} from '@/services/repositories/dailyRecordRepositoryWriteService';
import { getRecordForDateStrict as getRecordFromIndexedDB } from '@/services/storage/indexeddb/indexedDbRecordService';
import { getRecordFromFirestore } from '@/services/storage/firestore/firestoreRecordQueries';
import { updateRecordPartial as updateRecordPartialToFirestore } from '@/services/storage/firestore/firestoreRecordWrites';
import { attemptConflictAutoMergeRecovery } from '@/services/repositories/dailyRecordConflictAutoMergeController';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync on for this file through the real runtime switch, not a module double.
setFirestoreEnabled(true);

const buildPatient = (bedId: string, overrides: Partial<PatientData> = {}): PatientData => ({
  bedId,
  isBlocked: false,
  bedMode: 'Cama',
  hasCompanionCrib: false,
  patientName: `Paciente ${bedId}`,
  rut: '11.111.111-1',
  age: '40a',
  pathology: 'Diagnostico',
  specialty: Specialty.MEDICINA,
  status: PatientStatus.ESTABLE,
  admissionDate: '2026-02-18',
  hasWristband: false,
  devices: [],
  surgicalComplication: false,
  isUPC: false,
  ...overrides,
});

const buildDenseRecord = (date: string): DailyRecord => ({
  date,
  beds: {
    R1: buildPatient('R1', { handoffNote: 'long handoff note R1', cudyr: { score: 5 } as never }),
    R2: buildPatient('R2', { handoffNote: 'long handoff note R2', cudyr: { score: 4 } as never }),
    R3: buildPatient('R3', { handoffNote: 'long handoff note R3', cudyr: { score: 3 } as never }),
    R4: buildPatient('R4', { handoffNote: 'long handoff note R4', cudyr: { score: 6 } as never }),
  },
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: '2026-02-19T10:00:00.000Z',
  nurses: ['Enf. A', 'Enf. B'],
  nursesDayShift: ['Enf. A'],
  nursesNightShift: ['Enf. B'],
  tensDayShift: ['TENS A'],
  tensNightShift: ['TENS B'],
  activeExtraBeds: [],
  schemaVersion: 1,
  handoffNovedadesDayShift: 'novedades del día',
  handoffNovedadesNightShift: 'novedades nocturnas',
});

const buildSparseRecord = (date: string): DailyRecord => ({
  date,
  beds: { R1: buildPatient('R1') },
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: '2026-02-19T10:00:00.000Z',
  nurses: [],
  activeExtraBeds: [],
  schemaVersion: 1,
});

describe('Multi-tab regression — stale snapshot writes are detected', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(validationHelper, 'validateAndSalvageRecord').mockImplementation(record => record);
    vi.spyOn(repositoryAuditPort, 'logRepositoryConflictAutoMerged').mockResolvedValue(undefined);
    warnSpy = vi.spyOn(dailyRecordWriteLogger, 'warn').mockImplementation(() => {});
    vi.spyOn(dailyRecordWriteLogger, 'error').mockImplementation(() => {});
    vi.spyOn(dailyRecordWriteLogger, 'info').mockImplementation(() => {});
    vi.spyOn(dailyRecordWriteLogger, 'debug').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('blocks a stale full save when the remote record is significantly denser (DataRegressionError)', async () => {
    // Tab A loaded a sparse snapshot. Meanwhile, Tab B added 3 patients
    // and handoff context. Tab A now tries to save its old sparse view
    // — the integrity guard should detect the density drop.
    const date = '2026-02-19';
    const remoteDense = buildDenseRecord(date);
    const localStale = buildSparseRecord(date);

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(localStale);
    vi.mocked(getRecordFromFirestore).mockResolvedValueOnce(remoteDense);

    const result = await saveDetailed(localStale, undefined, {
      authoringSession: captureAuthoringSession(),
    });

    expect(result.state).not.toBe('confirmed');
    expect(result).toMatchObject({ state: 'not_saved', reason: 'blocked' });
    expect(result.blockingError?.name).toBe('DataRegressionError');
    expect(result.blockingError?.name).toBe('DataRegressionError');
  });

  it('blocks a save when the remote record uses a newer schema version (VersionMismatchError)', async () => {
    // Tab A is on an older app version; the remote record on Firestore
    // was written by a newer build. Saving anyway would silently
    // downgrade structured data, so the integrity guard rejects it.
    const date = '2026-02-19';
    const remoteNewer = { ...buildSparseRecord(date), schemaVersion: 999 };
    const local = buildSparseRecord(date);

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(local);
    vi.mocked(getRecordFromFirestore).mockResolvedValueOnce(remoteNewer);

    const result = await saveDetailed(local, undefined, {
      authoringSession: captureAuthoringSession(),
    });

    expect(result.state).not.toBe('confirmed');
    expect(result).toMatchObject({ state: 'not_saved', reason: 'blocked' });
    expect(result.blockingError?.name).toBe('VersionMismatchError');
    expect(result.blockingError?.name).toBe('VersionMismatchError');
  });

  it('preserves both tabs’ work when concurrent partial updates target disjoint paths', async () => {
    // Tab A patches beds.R1.pathology, Tab B patches beds.R2.pathology.
    // Both should land — there is no real conflict because the patches
    // touch different fields. We exercise this by issuing two
    // sequential updatePartial calls against the same baseline; both
    // should reach Firestore unchanged.
    const date = '2026-02-19';
    const baseline = buildDenseRecord(date);

    vi.mocked(getRecordFromIndexedDB).mockResolvedValue(baseline);
    vi.mocked(getRecordFromFirestore).mockResolvedValue(baseline);
    vi.mocked(updateRecordPartialToFirestore).mockResolvedValue(undefined);

    await updatePartial(
      date,
      { 'beds.R1.pathology': 'Diagnostico actualizado por Tab A' },
      { authoringSession: captureAuthoringSession() }
    );
    await updatePartial(
      date,
      { 'beds.R2.pathology': 'Diagnostico actualizado por Tab B' },
      { authoringSession: captureAuthoringSession() }
    );

    const calls = vi.mocked(updateRecordPartialToFirestore).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][1]).toMatchObject({
      'beds.R1.pathology': 'Diagnostico actualizado por Tab A',
    });
    expect(calls[1][1]).toMatchObject({
      'beds.R2.pathology': 'Diagnostico actualizado por Tab B',
    });
  });

  it('blocks field-shrinkage when a stale snapshot patch would overwrite a long diagnosis', async () => {
    // Classic DebouncedInput-style multi-tab regression: Tab A holds
    // a stale token while the remote record has already advanced with
    // a long pathology note. The shorter stale commit should be
    // blocked before it overwrites the remote text.
    const date = '2026-02-19';
    const longPathology =
      'Insuficiencia respiratoria aguda con requerimiento de soporte ventilatorio invasivo y monitoreo hemodinámico continuo';
    const current = {
      ...buildSparseRecord(date),
      beds: { R1: buildPatient('R1', { pathology: longPathology }) },
    };
    const remote = {
      ...current,
      lastUpdated: '2026-02-19T10:01:00.000Z',
    };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(current);
    vi.mocked(getRecordFromFirestore).mockResolvedValueOnce(remote);
    vi.mocked(updateRecordPartialToFirestore).mockResolvedValueOnce(undefined);

    const result = await updatePartialDetailed(
      date,
      { 'beds.R1.pathology': 'NAC' },
      { authoringSession: captureAuthoringSession() }
    );

    expect(result).toMatchObject({ state: 'not_saved', reason: 'blocked' });
    expect(result.blockingError?.name).toBe('DataRegressionError');

    const shrinkageCall = warnSpy.mock.calls.find(
      ([msg]: unknown[]) => typeof msg === 'string' && msg.includes('Field shrinkage')
    );
    expect(shrinkageCall).toBeDefined();
    expect(shrinkageCall?.[0]).toContain('beds.R1.pathology');
    expect(shrinkageCall?.[1]).toMatchObject({
      path: 'beds.R1.pathology',
      prevLength: longPathology.length,
      nextLength: 3,
    });
  });

  it('auto-merges partial updates when Firestore raises ConcurrencyError', async () => {
    // Tab A and Tab B both held the same lastUpdated; Firestore
    // accepted Tab B first, so Tab A's update fails with a
    // ConcurrencyError. The recovery controller should resolve via
    // auto-merge instead of dropping the patch.
    const date = '2026-02-19';
    const baseline = buildDenseRecord(date);
    // Tab B ganó el CAS escribiendo el MISMO campo: el retry re-basado no
    // aplica (el campo sí cambió remotamente) y debe correr el auto-merge.
    const remoteFromTabB = {
      ...baseline,
      lastUpdated: '2026-02-19T10:05:00.000Z',
      beds: {
        ...baseline.beds,
        R1: { ...baseline.beds.R1, pathology: 'Diagnostico actualizado por Tab B' },
      },
    };

    vi.mocked(getRecordFromIndexedDB).mockResolvedValueOnce(baseline);
    vi.mocked(getRecordFromFirestore).mockResolvedValue(remoteFromTabB);
    const concurrencyError = new Error('Concurrency conflict');
    concurrencyError.name = 'ConcurrencyError';
    vi.mocked(updateRecordPartialToFirestore).mockReset();
    vi.mocked(updateRecordPartialToFirestore).mockRejectedValueOnce(concurrencyError);
    vi.mocked(attemptConflictAutoMergeRecovery).mockResolvedValueOnce({ status: 'auto_merged' });

    const result = await updatePartialDetailed(
      date,
      {
        'beds.R1.pathology': 'Diagnostico actualizado por Tab A',
      },
      { authoringSession: captureAuthoringSession() }
    );

    expect(attemptConflictAutoMergeRecovery).toHaveBeenCalledWith(
      date,
      expect.objectContaining({ date }),
      expect.arrayContaining(['beds.R1.pathology']),
      captureAuthoringSession(),
      // A stale version merges and is sent again; only «changed elsewhere» is held at once.
      undefined
    );
    expect(result).toMatchObject({ state: 'local', cause: 'merged', concurrencyConflict: true });
  });
});
