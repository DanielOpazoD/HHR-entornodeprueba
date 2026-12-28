// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataFactory } from '@/tests/factories/DataFactory';
import { validateAndSalvageRecord } from '@/services/repositories/helpers/validationHelper';
import { tryValidatePatchedDailyRecord } from '@/services/repositories/helpers/scopedRecordValidation';
import { reconstructAuthorityPatchResponse } from '@/services/storage/firestore/dailyRecordAuthorityDeltaReconstructor';
import {
  appendOperationalTelemetryEvent,
  clearOperationalTelemetryStore,
  flushOperationalTelemetryStore,
} from '@/services/observability/operationalTelemetryStore';
import {
  createPrescriptionStorageImageService,
  revokeAllPrescriptionImageObjectUrls,
} from '@/features/prescriptions/services/prescriptionStorageImageService';
import { getLabResults, saveLabResults } from '@/features/laboratory/services/labFirestoreService';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

const require = createRequire(import.meta.url);
const {
  assertTrustedSpecialtyAssignments,
  assertUnusedSpecialtyDecisionIds,
} = require('../../../../functions/lib/specialty/specialtyAuditAuthority.js');
const {
  readEpisodeDocs,
} = require('../../../../functions/lib/daily-record/clinicalDerivedSplitWritePlan.js');

vi.mock('firebase/storage', () => ({
  ref: (_storage: unknown, path: string) => ({ path }),
  getBlob: vi.fn(async () => new Blob(['img'], { type: 'image/png' })),
}));

describe('PR 2 efficiency, batching and bounded-memory optimizations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setSessionGeneration('user:synthetic-perf', 'user:synthetic-perf');
    clearOperationalTelemetryStore();
    revokeAllPrescriptionImageObjectUrls();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('batches specialty audit provenance reads into a single transaction.getAll and skips cached verifiedPaths', async () => {
    const makeAuditDoc = (date: string, decisionId: string, episodeId: string, value: string) => ({
      recordDate: date,
      decisionId,
      episodeId,
      value,
      metadata: {
        schemaVersion: 3,
        decisionId,
        episodeId,
        recordDate: date,
        source: 'manual',
        assignedAt: '2026-06-01T10:00:00.000Z',
        assignedByUid: 'user-1',
        mutationId: decisionId,
      },
    });
    const auditA = makeAuditDoc('2026-06-01', 'dec-1', 'ep-1', 'Cirugía');
    const auditB = makeAuditDoc('2026-06-01', 'dec-2', 'ep-2', 'Pediatría');
    const store = new Map<string, Record<string, unknown>>([
      ['hospitals/hhr/dailyRecords/2026-06-01/specialtyDecisions/dec-1', auditA],
      ['hospitals/hhr/dailyRecords/2026-06-01/specialtyDecisions/dec-2', auditB],
    ]);

    const makeRef = (path: string) => ({
      path,
      collection: (name: string) => ({
        doc: (id: string) => makeRef(`${path}/${name}/${id}`),
      }),
    });
    const hospitalRef = makeRef('hospitals/hhr');
    const getAll = vi.fn(async (...refs: Array<{ path: string }>) =>
      refs.map(ref => ({
        exists: store.has(ref.path),
        data: () => store.get(ref.path),
      }))
    );
    const get = vi.fn();
    const transaction = { getAll, get };

    const record = {
      beds: {
        R1: {
          patientName: 'Paciente A',
          clinicalEpisodeId: 'ep-1',
          specialty: 'Cirugía',
          specialtyAssignment: auditA.metadata,
        },
        R2: {
          patientName: 'Paciente B',
          clinicalEpisodeId: 'ep-2',
          specialty: 'Pediatría',
          specialtyAssignment: auditB.metadata,
        },
      },
    };
    const verifiedPaths = new Set<string>();

    await assertTrustedSpecialtyAssignments({
      transaction,
      hospitalRef,
      records: [record, record],
      verifiedPaths,
    });
    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0]).toHaveLength(2);
    expect(get).not.toHaveBeenCalled();

    // A second pass in the same transaction reuses verifiedPaths without issuing another read.
    await assertTrustedSpecialtyAssignments({
      transaction,
      hospitalRef,
      records: [record],
      verifiedPaths,
    });
    expect(getAll).toHaveBeenCalledTimes(1);

    await assertUnusedSpecialtyDecisionIds({
      transaction,
      docRef: makeRef('hospitals/hhr/dailyRecords/2026-06-01'),
      decisions: [{ decisionId: 'dec-fresh-1' }, { decisionId: 'dec-fresh-2' }],
    });
    expect(getAll).toHaveBeenCalledTimes(2);
    expect(getAll.mock.calls[1]).toHaveLength(2);
  });

  it('batches split episode reads via getAll when available', async () => {
    const dayRef = {
      path: 'hospitals/hhr/dailyRecords/2026-06-01',
      collection: (name: string) => ({
        doc: (id: string) => ({
          id,
          path: `hospitals/hhr/dailyRecords/2026-06-01/${name}/${id}`,
        }),
      }),
    };
    const get = vi.fn();
    const getAll = vi.fn(async (refs: Array<{ id: string }>) =>
      refs.map(ref => ({ exists: true, data: () => ({ clinicalEpisodeId: ref.id }) }))
    );

    const docs = await readEpisodeDocs({
      get,
      getAll,
      dayRef,
      episodeIds: ['ep-2', 'ep-1', 'ep-2'],
    });

    expect(getAll).toHaveBeenCalledTimes(1);
    expect(getAll.mock.calls[0]?.[0]).toHaveLength(2);
    expect(get).not.toHaveBeenCalled();
    expect(docs.get('ep-1')).toEqual({ clinicalEpisodeId: 'ep-1' });
    expect(docs.get('ep-2')).toEqual({ clinicalEpisodeId: 'ep-2' });
  });

  it('uses structural sharing when reconstructing authority patch deltas', () => {
    const base = DataFactory.createMockDailyRecord('2026-06-01', {
      lastUpdated: '2026-06-01T10:00:00.000Z',
      beds: {
        R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente Uno', pathology: 'A' }),
        R2: DataFactory.createMockPatient('R2', { patientName: 'Paciente Dos', pathology: 'B' }),
      },
    });
    (base as { meta?: Record<string, unknown> }).meta = { revision: 3 };

    const result = reconstructAuthorityPatchResponse(
      {
        success: true,
        date: '2026-06-01',
        mode: 'enforced',
        authorityStatus: 'ok',
        violations: [],
        recordState: {
          lastUpdated: '2026-06-01T10:05:00.000Z',
          meta: { revision: 4 },
          delta: {
            baseRevision: 3,
            baseLastUpdated: '2026-06-01T10:00:00.000Z',
            values: { 'beds.R1.pathology': 'Actualizada' },
          },
        },
      },
      base
    );

    const reconstructed = result.recordState?.record;
    expect(reconstructed?.beds.R1.pathology).toBe('Actualizada');
    expect(base.beds.R1.pathology).toBe('A');
    expect(reconstructed?.beds.R2).toBe(base.beds.R2);
  });

  it('validates only touched fields for granular patches on a known validated record', () => {
    const raw = DataFactory.createMockDailyRecord('2026-06-01', {
      beds: {
        R1: DataFactory.createMockPatient('R1', { patientName: 'Paciente Uno' }),
        R2: DataFactory.createMockPatient('R2', { patientName: 'Paciente Dos' }),
      },
    });
    const validatedBase = validateAndSalvageRecord(raw, '2026-06-01');
    const patched = {
      ...validatedBase,
      beds: {
        ...validatedBase.beds,
        R1: { ...validatedBase.beds.R1, pathology: 'Neumonía' },
      },
      lastUpdated: '2026-06-01T11:00:00.000Z',
    };

    const fastValidated = tryValidatePatchedDailyRecord(validatedBase, patched, [
      'beds.R1.pathology',
    ]);
    expect(fastValidated).not.toBeNull();
    expect(fastValidated?.beds.R1.pathology).toBe('Neumonía');
    expect(fastValidated?.beds.R2).toBe(validatedBase.beds.R2);

    // Unvalidated bases or invalid touched values safely return null for full validation/salvage.
    expect(tryValidatePatchedDailyRecord(raw, patched, ['beds.R1.pathology'])).toBeNull();
    const broken = { ...patched, date: 'invalid-date' };
    expect(tryValidatePatchedDailyRecord(validatedBase, broken, ['date'])).toBeNull();
  });

  it('caps prescription ObjectURL cache with LRU eviction and revokes evicted URLs', async () => {
    let seq = 0;
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      seq += 1;
      return `blob:prescription-${seq}`;
    });
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const service = createPrescriptionStorageImageService({
      storageRuntime: { getStorage: async () => ({}) as never },
    });

    for (let i = 1; i <= 42; i += 1) {
      await service.resolveDownloadUrl(`prescriptions/doc-${i}.png`);
    }

    expect(createObjectURL).toHaveBeenCalledTimes(42);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:prescription-1');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:prescription-2');
  });

  it('caps in-memory session lab results cache to 50 patients using LRU eviction', async () => {
    for (let i = 1; i <= 52; i += 1) {
      const rut = `${10000000 + i}-1`;
      await saveLabResults(
        rut,
        `Paciente ${i}`,
        [
          {
            url: `https://syslab.test/${i}`,
            findings: [
              {
                section: 'Bioquímica',
                analysis: 'Creatinina',
                result: '1.0',
                unit: 'mg/dL',
                refValue: '0.6-1.2',
              },
            ],
          },
        ],
        [
          {
            id: `exam-${i}`,
            link: `https://syslab.test/${i}`,
            date: '01/06/2026',
            time: '08:00',
            origin: 'HOSP',
            patientName: `Paciente ${i}`,
            exams: ['Creatinina'],
          },
        ]
      );
    }

    await expect(getLabResults('10000001-1')).resolves.toBeNull();
    await expect(getLabResults('10000002-1')).resolves.toBeNull();
    await expect(getLabResults('10000052-1')).resolves.not.toBeNull();
  });

  it('debounces localStorage persistence for bursts of operational telemetry events', () => {
    vi.useFakeTimers();
    const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
    setItemSpy.mockClear();

    for (let i = 0; i < 5; i += 1) {
      appendOperationalTelemetryEvent({
        category: 'sync',
        status: 'degraded',
        operation: 'firestore_write',
        timestamp: '2026-06-01T10:00:00.000Z',
        issues: [`burst-${i}`],
      });
    }

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(window.localStorage.getItem('operationalTelemetryEvents')).toBeNull();
    vi.advanceTimersByTime(500);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(window.localStorage.getItem('operationalTelemetryEvents') || '[]')
    ).toHaveLength(5);

    // Explicit flush cancels any pending debounce and writes immediately.
    appendOperationalTelemetryEvent({
      category: 'sync',
      status: 'degraded',
      operation: 'refresh_daily_record',
      timestamp: '2026-06-01T10:01:00.000Z',
      issues: [],
    });
    flushOperationalTelemetryStore();
    expect(setItemSpy).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(window.localStorage.getItem('operationalTelemetryEvents') || '[]')
    ).toHaveLength(6);
  });
});
