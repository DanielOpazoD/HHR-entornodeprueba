import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAdminMock,
  createDailyRecordWriteAuthorityFunctions,
  makeContext as makeWriteContext,
  makeRecord,
} from './dailyRecordWriteAuthorityFunctions.test-support';
import {
  createClinicalAdminMock,
  createRayenClinicalEnrichmentFunctions,
  digestPayload,
  makeClinicalRecord,
  makeContext as makeClinicalContext,
  makePayload,
} from './rayenClinicalEnrichmentFunctions.test-support';
import {
  createDailyRecordRestoreFunctions,
  Timestamp as RestoreTimestamp,
  type Data,
} from './dailyRecordRestore.test-support';

const require = createRequire(import.meta.url);
const {
  HISTORICAL_WRITE_FREEZE_FLOOR_DATE,
  HISTORICAL_WRITE_FREEZE_WINDOW_DAYS,
  assertHistoricalWriteNotFrozen,
  isHistoricalWriteFrozenDate,
  resolveHistoricalWriteFreezeCutoffDate,
} = require('../../../functions/lib/daily-record/dailyRecordWritePolicy.js');
const {
  createAdminCudyrResultFunctions,
} = require('../../../functions/lib/cudyr/adminCudyrResultFunctions.js');

const FROZEN_ERROR = {
  code: 'failed-precondition',
  message: expect.stringContaining('Registro histórico congelado (>60 días)'),
};

const makeRecordForDate = (date: string) => {
  const base = makeRecord();
  return {
    ...base,
    date,
    lastUpdated: `${date}T10:00:00.000Z`,
    meta: { revision: 2 },
    beds: {
      R1: {
        ...base.beds.R1,
        admissionDate: date,
        evaluationScores: {
          cudyr: {
            category: 'C1',
            recordedDate: date,
            source: 'Eloísa · Gestión de Camas',
          },
        },
      },
    },
  };
};

const runFullSave = (date: string) => {
  const remote = makeRecordForDate(date);
  const { admin, set } = createAdminMock({ remoteData: remote });
  const api = createDailyRecordWriteAuthorityFunctions({
    firestore: admin.firestore(),
    Timestamp: admin.firestore.Timestamp,
    resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
  });
  const candidate = structuredClone(remote);
  (candidate.beds.R1 as Record<string, unknown>).pathology = 'Actualización sintética';
  return {
    set,
    promise: api.saveDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        date,
        record: candidate,
        expectedLastUpdated: remote.lastUpdated,
        mode: 'enforced',
        origin: 'direct_save',
        syncContract: {
          baseRevision: 2,
          expectedVersion: remote.lastUpdated,
          changedPaths: ['beds.R1.pathology'],
          mutationId: `mut-save-${date}`,
        },
      },
      ...makeWriteContext(),
    }),
  };
};

const runPatch = (
  date: string,
  patch: Record<string, unknown> = { 'beds.R1.pathology': 'Cambio sintético' }
) => {
  const remote = makeRecordForDate(date);
  const { admin, update } = createAdminMock({ remoteData: remote });
  const api = createDailyRecordWriteAuthorityFunctions({
    firestore: admin.firestore(),
    Timestamp: admin.firestore.Timestamp,
    resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
  });
  return {
    update,
    promise: api.patchDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        date,
        patch,
        expectedLastUpdated: remote.lastUpdated,
        mode: 'enforced',
        origin: 'direct_partial_update',
        syncContract: {
          baseRevision: 2,
          expectedVersion: remote.lastUpdated,
          changedPaths: Object.keys(patch),
          mutationId: `mut-patch-${date}`,
        },
      },
      ...makeWriteContext(),
    }),
  };
};

const runClinicalEnrichment = (date: string, { withCommittedReceipt = false } = {}) => {
  const remote = makeClinicalRecord();
  remote.date = date;
  remote.lastUpdated = `${date}T10:00:00.000Z`;
  const payload = {
    ...makePayload(),
    date,
    authorityDate: date,
    expectedLastUpdated: remote.lastUpdated,
  };
  if (withCommittedReceipt) {
    remote.meta = {
      revision: 5,
      clinicalEnrichmentReceipts: [
        {
          runId: payload.runId,
          mutationId: payload.mutationId,
          fieldContractVersion: payload.fieldContractVersion,
          canonicalDigest: digestPayload(payload),
        },
      ],
    };
  }
  const admin = createClinicalAdminMock(remote, { authorityDate: date });
  const api = createRayenClinicalEnrichmentFunctions({
    firestore: admin.firestore(),
    Timestamp: admin.firestore.Timestamp,
    resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
  });
  return {
    set: admin.set,
    promise: api.applyRayenClinicalEnrichmentBatchSantiago.run({
      data: payload,
      ...makeClinicalContext(),
    }),
  };
};

const runAdminCudyr = (date: string) => {
  const remote = makeRecordForDate(date);
  const set = vi.fn();
  const recordRef = {
    id: date,
    collection: vi.fn(() => ({ doc: vi.fn(() => ({ id: 'history-1' })) })),
  };
  const auditRef = { id: 'audit-1' };
  const dailyRecords = { doc: vi.fn(() => recordRef) };
  const auditLogs = { doc: vi.fn(() => auditRef) };
  const hospitalRef = {
    collection: vi.fn((name: string) => (name === 'auditLogs' ? auditLogs : dailyRecords)),
  };
  const firestore = {
    collection: vi.fn(() => ({ doc: vi.fn(() => hospitalRef) })),
    runTransaction: vi.fn(async (callback: (tx: unknown) => unknown) =>
      callback({
        get: vi.fn(async () => ({ exists: true, data: () => remote })),
        set,
      })
    ),
  };
  const api = createAdminCudyrResultFunctions({
    firestore,
    Timestamp: {
      now: vi.fn(() => ({
        seconds: 42,
        nanoseconds: 0,
        toDate: () => new Date(`${date}T12:00:00.000Z`),
      })),
    },
    resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
  });
  return {
    set,
    promise: api.setAdminCudyrResultSantiago.run({
      data: {
        date,
        bedId: 'R1',
        clinicalCrib: false,
        clinicalEpisodeId: 'ep-uno',
        category: 'B2',
        expectedLastUpdated: remote.lastUpdated,
      },
      auth: { uid: 'admin-uid', token: { email: 'admin@example.com' } },
    }),
  };
};

const createPitrHarnessForDate = (date: string, nowMs: number) => {
  const dayPath = `hospitals/hanga_roa/dailyRecords/${date}`;
  const currentRecord = {
    date,
    beds: {
      R1: {
        patientName: 'Paciente sintético',
        rut: '11.111.111-1',
        clinicalEpisodeId: 'ep-pitr-1',
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: `${date}T15:30:00.000Z`,
    meta: { revision: 10 },
  };
  const docs = new Map<string, Data>([[dayPath, currentRecord]]);
  let seq = 0;
  interface Ref {
    path: string;
    id: string;
    collection: (name: string) => Collection;
  }
  interface Collection {
    path: string;
    doc: (id?: string) => Ref;
  }
  const collection = (path: string): Collection => ({
    path,
    doc: (id = `auto-${++seq}`): Ref => ({
      id,
      path: `${path}/${id}`,
      collection: name => collection(`${path}/${id}/${name}`),
    }),
  });
  const snapshot = (path: string) => ({
    id: path.split('/').at(-1),
    exists: docs.has(path),
    data: () => docs.get(path),
  });
  const firestore = {
    collection,
    runTransaction: async <T>(run: (tx: unknown) => Promise<T>) => {
      const writes: Array<{ ref: Ref; data: Data }> = [];
      const tx = {
        get: async (ref: Ref | Collection) => {
          if ('id' in ref) return snapshot(ref.path);
          return {
            docs: [...docs.keys()]
              .filter(
                path =>
                  path.startsWith(ref.path + '/') &&
                  !path.substring(ref.path.length + 1).includes('/')
              )
              .map(snapshot),
          };
        },
        set: (ref: Ref, data: Data) => writes.push({ ref, data }),
      };
      const result = await run(tx);
      for (const write of writes) docs.set(write.ref.path, write.data);
      return result;
    },
  };
  const api = createDailyRecordRestoreFunctions({
    firestore,
    Timestamp: RestoreTimestamp,
    resolveRoleForEmail: async () => 'admin',
    clock: () => nowMs,
    readHistorical: async () => ({
      record: { ...currentRecord, lastUpdated: `${date}T14:00:00.000Z`, meta: { revision: 3 } },
      docs: [],
    }),
  });
  return { api, currentRecord, docs, dayPath };
};

describe('historical write freeze server policy (60 days / floor 2026-11-15)', () => {
  afterEach(() => vi.useRealTimers());

  it('computes the exact cutoff floor and 60-day rolling transition', () => {
    expect(HISTORICAL_WRITE_FREEZE_FLOOR_DATE).toBe('2026-11-15');
    expect(HISTORICAL_WRITE_FREEZE_WINDOW_DAYS).toBe(60);

    expect(resolveHistoricalWriteFreezeCutoffDate('2027-01-02')).toBe('2026-11-15');
    expect(resolveHistoricalWriteFreezeCutoffDate('2027-01-14')).toBe('2026-11-15');
    expect(resolveHistoricalWriteFreezeCutoffDate('2027-01-15')).toBe('2026-11-16');
    expect(resolveHistoricalWriteFreezeCutoffDate('2027-02-01')).toBe('2026-12-03');
    // Historical clocks before the floor still apply the 60-day rolling cutoff cleanly.
    expect(resolveHistoricalWriteFreezeCutoffDate('2026-05-13')).toBe('2026-03-14');

    expect(isHistoricalWriteFrozenDate('2026-11-14', '2027-01-02')).toBe(true);
    expect(isHistoricalWriteFrozenDate('2026-11-15', '2027-01-02')).toBe(false);
    expect(isHistoricalWriteFrozenDate('2026-12-02', '2027-02-01')).toBe(true);
    expect(isHistoricalWriteFrozenDate('2026-12-03', '2027-02-01')).toBe(false);
    expect(isHistoricalWriteFrozenDate('not-a-date', '2027-01-02')).toBe(false);

    // 2027-01-15T04:59:59Z is still 2027-01-14 23:59:59 in Rapa Nui (UTC-5): cutoff stays 2026-11-15.
    expect(() =>
      assertHistoricalWriteNotFrozen('2026-11-15', Date.parse('2027-01-15T04:59:59.000Z'))
    ).not.toThrow();
    // 2027-01-15T05:00:00Z is 2027-01-15 00:00:00 in Rapa Nui: cutoff rolls to 2026-11-16.
    expect(() =>
      assertHistoricalWriteNotFrozen('2026-11-15', Date.parse('2027-01-15T05:00:00.000Z'))
    ).toThrow(/Registro histórico congelado/);
  });

  it('on 2027-01-02 blocks 2026-11-14 and allows 2026-11-15 for admin across all write callables', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-02T17:00:00.000Z') });

    const frozenSave = runFullSave('2026-11-14');
    await expect(frozenSave.promise).rejects.toMatchObject(FROZEN_ERROR);
    expect(frozenSave.set).not.toHaveBeenCalled();

    const frozenPatchBed = runPatch('2026-11-14');
    await expect(frozenPatchBed.promise).rejects.toMatchObject(FROZEN_ERROR);
    expect(frozenPatchBed.update).not.toHaveBeenCalled();

    const frozenPatchDayField = runPatch('2026-11-14', { handoffNovedadesDayShift: 'Nota tardía' });
    await expect(frozenPatchDayField.promise).rejects.toMatchObject(FROZEN_ERROR);
    expect(frozenPatchDayField.update).not.toHaveBeenCalled();

    const frozenEnrichment = runClinicalEnrichment('2026-11-14');
    await expect(frozenEnrichment.promise).rejects.toMatchObject(FROZEN_ERROR);
    expect(frozenEnrichment.set).not.toHaveBeenCalled();

    // Replaying an already-committed idempotent batch still returns its receipt on a frozen day.
    const frozenIdempotentReplay = runClinicalEnrichment('2026-11-14', {
      withCommittedReceipt: true,
    });
    await expect(frozenIdempotentReplay.promise).resolves.toMatchObject({
      success: true,
      authorityStatus: 'idempotent',
      revision: 5,
    });
    expect(frozenIdempotentReplay.set).not.toHaveBeenCalled();

    const frozenCudyr = runAdminCudyr('2026-11-14');
    await expect(frozenCudyr.promise).rejects.toMatchObject(FROZEN_ERROR);
    expect(frozenCudyr.set).not.toHaveBeenCalled();

    const allowedSave = runFullSave('2026-11-15');
    await expect(allowedSave.promise).resolves.toMatchObject({ success: true });
    expect(allowedSave.set).toHaveBeenCalledOnce();

    const allowedPatch = runPatch('2026-11-15');
    await expect(allowedPatch.promise).resolves.toMatchObject({ success: true });
    expect(allowedPatch.update).toHaveBeenCalledOnce();

    const allowedEnrichment = runClinicalEnrichment('2026-11-15');
    await expect(allowedEnrichment.promise).resolves.toMatchObject({
      success: true,
      authorityStatus: 'ok',
    });
    expect(allowedEnrichment.set).toHaveBeenCalledOnce();

    const allowedCudyr = runAdminCudyr('2026-11-15');
    await expect(allowedCudyr.promise).resolves.toMatchObject({ success: true, category: 'B2' });
    expect(allowedCudyr.set).toHaveBeenCalled();
  });

  it('on 2027-02-01 enforces the rolling 60-day cutoff (blocks 2026-12-02, allows 2026-12-03)', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T17:00:00.000Z') });

    await expect(runFullSave('2026-12-02').promise).rejects.toMatchObject(FROZEN_ERROR);
    await expect(runPatch('2026-12-02').promise).rejects.toMatchObject(FROZEN_ERROR);
    await expect(runClinicalEnrichment('2026-12-02').promise).rejects.toMatchObject(FROZEN_ERROR);
    await expect(runAdminCudyr('2026-12-02').promise).rejects.toMatchObject(FROZEN_ERROR);

    await expect(runFullSave('2026-12-03').promise).resolves.toMatchObject({ success: true });
    await expect(runPatch('2026-12-03').promise).resolves.toMatchObject({ success: true });
    await expect(runClinicalEnrichment('2026-12-03').promise).resolves.toMatchObject({
      success: true,
      authorityStatus: 'ok',
    });
    await expect(runAdminCudyr('2026-12-03').promise).resolves.toMatchObject({
      success: true,
      category: 'B2',
    });
  });

  it('keeps restoreDailyRecordSantiago (PITR) explicitly exempt for frozen dates', async () => {
    const nowMs = Date.parse('2027-01-02T17:00:00.000Z');
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(nowMs) });
    const frozenDate = '2026-08-01';
    const { api, currentRecord, docs, dayPath } = createPitrHarnessForDate(frozenDate, nowMs);

    const result = await api.restoreDailyRecordSantiago.run({
      data: {
        date: frozenDate,
        readTime: '2027-01-02T16:00:00.000Z',
        expectedLastUpdated: currentRecord.lastUpdated,
        confirmationDate: frozenDate,
      },
      auth: { uid: 'synthetic-admin', token: { email: 'admin@example.com' } },
    });

    expect(result).toMatchObject({
      success: true,
      date: frozenDate,
      revision: 11,
    });
    expect(docs.get(dayPath)?.meta).toMatchObject({ revision: 11 });
  });
});
