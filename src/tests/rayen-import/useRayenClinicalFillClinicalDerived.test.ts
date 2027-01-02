// @vitest-environment jsdom
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { applyHistoricalCudyrBatchAuthoritatively } from '@/features/rayen-import/workflow/applyHistoricalCudyr';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import * as eloisaStaffRegistry from '@/services/staff/eloisaStaffRegistry';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { ClinicalDerivedEpisodeDoc } from '@/types/domain/clinicalDerived';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';

const mocks = vi.hoisted(() => ({
  readDocs: vi.fn(),
  readDoc: vi.fn(),
  runClinicalFill: vi.fn(),
  applyFillBatch: vi.fn(),
}));

vi.mock('@/services/storage/firestore/clinicalDerivedEpisodeReader', () => ({
  readClinicalDerivedEpisodeDocs: mocks.readDocs,
  readClinicalDerivedEpisodeDoc: mocks.readDoc,
}));
vi.mock('@/features/rayen-import/clinicalFillRunner', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/rayen-import/clinicalFillRunner')>()),
  runClinicalFill: mocks.runClinicalFill,
}));
vi.mock('@/features/rayen-import/workflow/applyClinicalEnrichmentBatch', () => ({
  applyClinicalFillBatch: mocks.applyFillBatch,
}));
vi.mock('@/features/rayen-import/hooks/useRayenFillStatus', () => ({
  beginRayenFill: () => true,
  endRayenFill: vi.fn(),
  getRayenFillAttemptId: () => 7,
  reportRayenFillProgress: vi.fn(),
  registerRayenFillAbort: vi.fn(),
}));

import { resetRayenClinicalFillQueueForTests } from '@/features/rayen-import/workflow/rayenClinicalFillQueue';
import { resolveConfirmedRayenCensusHandoff } from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import { createRayenClinicalFill } from '@/features/rayen-import/workflow/rayenClinicalFill';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const DATE = '2026-11-02';
const GENERATION = 'gen_synthetic_a';
const RUN_ID = 'run-synthetic';
const reading = (label: string) => [{ recordedDate: DATE, recordedAt: `${DATE} 08:00`, label }];

const splitDay = (revision = 5, marked = true): DailyRecord =>
  asStoredDailyRecordShape({
    date: DATE,
    lastUpdated: `${DATE}T10:0${revision}:00.000Z`,
    meta: { revision },
    ...(marked ? { clinicalDerivedLayout: { version: 1, generation: GENERATION } } : {}),
    beds: {
      R1: {
        bedId: 'R1',
        patientName: 'Madre Sintética',
        clinicalEpisodeId: 'ep_mother',
        vitalSignsHistory: reading('embedded-mother'),
        clinicalCrib: {
          bedId: 'R1',
          patientName: 'RN Sintético',
          clinicalEpisodeId: 'ep_newborn',
          vitalSignsHistory: reading('embedded-newborn'),
        },
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
    rayenSync: { runId: RUN_ID },
    rayenSyncHistory: [
      {
        id: RUN_ID,
        startedAt: `${DATE}T09:00:00.000Z`,
        by: 'Operador Sintético',
        status: 'applied',
        sourceDate: DATE,
        policy: { mode: 'preview', clinicalBatchMode: 'enforced', revision: 1 },
      },
    ],
  });

const doc = (clinicalEpisodeId: string, dayRevision: number, history: unknown) =>
  ({
    schemaVersion: 1,
    date: DATE,
    clinicalEpisodeId,
    layoutGeneration: GENERATION,
    dayRevision,
    clinicalSyncCheckpoint: null,
    vitalSignsHistory: history,
  }) as ClinicalDerivedEpisodeDoc;

const docsAt = (dayRevision: number) => ({
  status: 'resolved',
  fromCache: false,
  docs: [
    doc('ep_mother', dayRevision, reading('doc-mother')),
    doc('ep_newborn', dayRevision, null),
  ],
});

const renderFill = (loadDailyRecord: () => Promise<DailyRecord>) => {
  const completeRun = vi.fn().mockResolvedValue(undefined);
  const patchDailyRecord = vi.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() =>
    createRayenClinicalFill({
      nurseCatalog: [],
      tensCatalog: [],
      loadDailyRecord: vi.fn(loadDailyRecord),
      completeRun,
      onStaffingProposal: vi.fn(),
      createId: () => 'id',
    })
  );
  return { fill: result.current, completeRun, patchDailyRecord };
};

const handoffOf = (confirmed: DailyRecord) =>
  resolveConfirmedRayenCensusHandoff(
    {
      record: confirmed,
      result: {
        date: DATE,
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
      } as DailyRecordWriteResult,
    },
    {
      date: DATE,
      clinicalDay: DATE,
      runId: RUN_ID,
      diff: { conflicts: [] } as unknown as Pick<
        CensusImportDiff,
        'conflicts' | 'deferredHistoricalAdmissionBedIds'
      >,
    }
  );

const metaOf = (record: DailyRecord) => (record as unknown as { meta?: unknown }).meta;
const motherHistory = (record: DailyRecord) => record.beds.R1.vitalSignsHistory;
const newbornHistory = (record: DailyRecord) => record.beds.R1.clinicalCrib?.vitalSignsHistory;
/** What the fill's one batch write receives: the runner is mocked, so call it here. */
const batchInput = async () => {
  await mocks.runClinicalFill.mock.calls[0][2].persistBatch([]);
  return mocks.applyFillBatch.mock.calls[0][0];
};

afterEach(() => {
  setFirestoreEnabled(true);
  vi.restoreAllMocks();
});

describe('Rayen clinical fill on a split day (D10)', () => {
  beforeEach(() => {
    resetRayenClinicalFillQueueForTests();
    vi.clearAllMocks();
    vi.spyOn(eloisaStaffRegistry, 'registerEloisaStaff').mockResolvedValue([]);
    setFirestoreEnabled(true);
    mocks.runClinicalFill.mockResolvedValue({ total: 2, patched: 0, errors: [] });
    mocks.applyFillBatch.mockResolvedValue({ patientWrites: 0, historySnapshots: 0 });
  });

  it('overlays the reloaded day for the fill and the batch; never the audit record', async () => {
    const loaded = splitDay();
    const loadDailyRecord = vi.fn(async () => loaded);
    const { fill, completeRun } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValue(docsAt(5));

    await act(async () => {
      await fill(loaded);
    });

    expect(mocks.readDocs).toHaveBeenCalledWith(DATE, GENERATION, { source: 'server' });
    const filled = mocks.runClinicalFill.mock.calls[0][0] as DailyRecord;
    expect(motherHistory(filled)).toEqual(reading('doc-mother'));
    expect(newbornHistory(filled)).toBeUndefined();
    expect(metaOf(filled)).toEqual(metaOf(loaded));
    expect((await batchInput()).record).toBe(filled);
    // The audit completion and the retry evidence keep the day as read, without documents.
    expect(completeRun.mock.calls[0][0]).toBe(loaded);
    expect(motherHistory(loaded)).toEqual(reading('embedded-mother'));
  });

  it('overlays the batch re-read at its write turn too', async () => {
    const loaded = splitDay();
    const refreshed = splitDay(6);
    const loadDailyRecord = vi
      .fn<() => Promise<DailyRecord>>()
      .mockResolvedValueOnce(loaded)
      .mockResolvedValueOnce(refreshed);
    const { fill } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValueOnce(docsAt(5)).mockResolvedValueOnce(docsAt(6));

    await act(async () => {
      await fill(loaded);
    });
    const current = (await (await batchInput()).refreshRecord()) as DailyRecord;

    expect(loadDailyRecord).toHaveBeenCalledTimes(2);
    expect(current).not.toBe(refreshed);
    expect(metaOf(current)).toEqual(metaOf(refreshed));
    expect(motherHistory(current)).toEqual(reading('doc-mother'));
    expect(motherHistory(refreshed)).toEqual(reading('embedded-mother'));
  });

  it('overlays a confirmed census handoff without reloading the day', async () => {
    const confirmed = splitDay();
    const loadDailyRecord = vi.fn(async () => confirmed);
    const { fill, completeRun } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValue(docsAt(5));
    const handoff = handoffOf(confirmed);

    await act(async () => {
      await fill(handoff);
    });

    expect(loadDailyRecord).not.toHaveBeenCalled();
    expect(motherHistory(mocks.runClinicalFill.mock.calls[0][0])).toEqual(reading('doc-mother'));
    expect(completeRun.mock.calls[0][0]).toBe(confirmed);
  });

  it('re-reads the day once when a document is ahead and continues from the newer day', async () => {
    const stale = splitDay(5);
    const caughtUp = splitDay(6);
    const loadDailyRecord = vi
      .fn<() => Promise<DailyRecord>>()
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(caughtUp);
    const { fill, completeRun } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValue(docsAt(6));

    await act(async () => {
      await fill(stale);
    });

    expect(loadDailyRecord).toHaveBeenCalledTimes(2);
    expect(metaOf(mocks.runClinicalFill.mock.calls[0][0])).toEqual({ revision: 6 });
    expect(completeRun.mock.calls[0][0]).toBe(caughtUp);
  });

  it('fails closed like a record that cannot load when the day stays behind its documents', async () => {
    const stale = splitDay(5);
    const loadDailyRecord = vi.fn(async () => stale);
    const { fill, completeRun } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValue(docsAt(6));

    let outcome;
    await act(async () => {
      outcome = await fill(stale);
    });

    expect(loadDailyRecord).toHaveBeenCalledTimes(2);
    expect(mocks.runClinicalFill).not.toHaveBeenCalled();
    expect(completeRun).toHaveBeenCalledWith(
      stale,
      expect.objectContaining({
        patched: 0,
        errors: [expect.objectContaining({ message: 'clinical_record_load_failed' })],
      }),
      null,
      RUN_ID,
      { checkSession: expect.any(Function) }
    );
    expect(outcome).toEqual({
      status: 'failed',
      retry: expect.objectContaining({
        type: 'clinical_retry',
        pendingClinicalEpisodeIds: ['ep_mother', 'ep_newborn'],
      }),
    });
  });

  it('keeps the un-overlaid day in the retry token of a partial fill', async () => {
    const confirmed = splitDay();
    const { fill } = renderFill(vi.fn(async () => confirmed));
    mocks.readDocs.mockResolvedValue(docsAt(5));
    mocks.runClinicalFill.mockResolvedValueOnce({
      total: 2,
      patched: 1,
      errors: [
        {
          bedId: 'R1',
          clinicalEpisodeId: 'ep_mother',
          source: 'vitals',
          reason: 'source_unavailable',
          message: 'synthetic',
        },
      ],
    });

    let outcome: { status: string; retry?: { source: { record?: DailyRecord } } } | undefined;
    await act(async () => {
      outcome = (await fill(handoffOf(confirmed))) as typeof outcome;
    });

    expect(outcome?.status).toBe('partial');
    expect(outcome?.retry?.source.record).toBe(confirmed);
    expect(motherHistory(confirmed)).toEqual(reading('embedded-mother'));
  });

  it('stops without filling when the re-read day belongs to a newer run', async () => {
    const stale = splitDay(5);
    const overtaken = splitDay(6);
    (overtaken as unknown as { rayenSync: { runId: string } }).rayenSync = { runId: 'run-newer' };
    const loadDailyRecord = vi
      .fn<() => Promise<DailyRecord>>()
      .mockResolvedValueOnce(stale)
      .mockResolvedValueOnce(overtaken);
    const { fill, completeRun } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValue(docsAt(6));

    let outcome;
    await act(async () => {
      outcome = await fill(stale);
    });

    expect(outcome).toEqual({ status: 'failed' });
    expect(loadDailyRecord).toHaveBeenCalledTimes(2);
    expect(mocks.runClinicalFill).not.toHaveBeenCalled();
    expect(completeRun).not.toHaveBeenCalled();
  });

  it('reads no episode document while the run waits for its policy', async () => {
    const pending = splitDay();
    (pending as unknown as { rayenSyncHistory: unknown[] }).rayenSyncHistory = [];
    const { fill, completeRun } = renderFill(vi.fn(async () => pending));

    let outcome: { status: string; retry?: unknown } | undefined;
    await act(async () => {
      outcome = (await fill(pending)) as typeof outcome;
    });

    expect(mocks.readDocs).not.toHaveBeenCalled();
    expect(mocks.runClinicalFill).not.toHaveBeenCalled();
    expect(completeRun).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ status: 'failed', retry: { type: 'clinical_retry' } });
  });

  it('reuses the strict overlaid view at the write turn when server revision and layout did not change', async () => {
    const loaded = splitDay(5);
    const sameServerDay = splitDay(5);
    const loadDailyRecord = vi
      .fn<() => Promise<DailyRecord>>()
      .mockResolvedValueOnce(loaded)
      .mockResolvedValueOnce(sameServerDay);
    const { fill } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValueOnce(docsAt(5));

    await act(async () => {
      await fill(loaded);
    });
    const current = (await (await batchInput()).refreshRecord()) as DailyRecord;

    expect(loadDailyRecord).toHaveBeenCalledTimes(2);
    expect(mocks.readDocs).toHaveBeenCalledTimes(1);
    expect(metaOf(current)).toEqual(metaOf(loaded));
    expect(motherHistory(current)).toEqual(reading('doc-mother'));
  });

  it.each(['unchanged', 'revision', 'generation', 'missing revision', 'timestamp'] as const)(
    'rechecks the historical CUDYR day and reloads episode documents only if needed (%s)',
    async change => {
      const original = splitDay(5);
      const latest = splitDay(5);
      if (change === 'timestamp') latest.lastUpdated = splitDay(6).lastUpdated;
      if (change === 'revision') Object.assign(latest, { meta: { revision: 6 } });
      if (change === 'generation')
        latest.clinicalDerivedLayout = { version: 1, generation: 'gen_synthetic_b' };
      if (change === 'missing revision') Object.assign(latest, { meta: {} });
      const load = vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(latest);
      mocks.readDocs.mockResolvedValueOnce(docsAt(5));
      if (change !== 'unchanged')
        mocks.readDocs.mockResolvedValueOnce({ status: 'resolved', fromCache: false, docs: [] });
      const applyBatch = vi.fn().mockResolvedValue({ patientWrites: 1, historySnapshots: 1 });
      await applyHistoricalCudyrBatchAuthoritatively({
        dailyRecord: { ...buildMockDailyRecordRepository(), getAuthoritativeForDate: load },
        sourceRecord: { ...splitDay(), date: '2026-11-03' },
        censusDay: DATE,
        role: 'admin',
        runId: RUN_ID,
        items: [
          {
            clinicalEpisodeId: 'ep_mother',
            cudyr: { category: 'C1', recordedDate: DATE, source: 'Eloísa · Gestión de Camas' },
          },
        ],
        applyBatch,
      });
      const batch = applyBatch.mock.calls[0][0];
      expect(batch.record).toBe(original);
      const current = await batch.refreshRecord();
      expect(load).toHaveBeenCalledTimes(2);
      expect(mocks.readDocs).toHaveBeenCalledTimes(change === 'unchanged' ? 1 : 2);
      expect(motherHistory(current)).toEqual(
        reading(change === 'unchanged' ? 'doc-mother' : 'embedded-mother')
      );
    }
  );

  it('passes the committed un-overlaid day captured after batch commit to completeRun', async () => {
    const loaded = splitDay(5);
    const committed = splitDay(6);
    const loadDailyRecord = vi
      .fn<() => Promise<DailyRecord>>()
      .mockResolvedValueOnce(loaded)
      .mockResolvedValueOnce(committed);
    const { fill, completeRun } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValueOnce(docsAt(5));
    mocks.runClinicalFill.mockImplementationOnce(async (_view, _day, deps) => {
      await deps.persistBatch([]);
      return { total: 2, patched: 1, errors: [] };
    });
    mocks.applyFillBatch.mockImplementationOnce(async ({ refreshCommittedRecord }) => {
      await refreshCommittedRecord?.();
      return { patientWrites: 1, historySnapshots: 1 };
    });

    await act(async () => {
      await fill(loaded);
    });

    expect(completeRun).toHaveBeenCalledTimes(1);
    expect(completeRun.mock.calls[0][0]).toBe(committed);
    expect(motherHistory(completeRun.mock.calls[0][0])).toEqual(reading('embedded-mother'));
    expect(mocks.readDocs).toHaveBeenCalledTimes(1);
  });

  it('refreshes the day after a committed batch without reading documents', async () => {
    const loaded = splitDay();
    const loadDailyRecord = vi.fn(async () => loaded);
    const { fill } = renderFill(loadDailyRecord);
    mocks.readDocs.mockResolvedValue(docsAt(5));

    await act(async () => {
      await fill(loaded);
    });
    mocks.readDocs.mockClear();
    loadDailyRecord.mockClear();
    await (await batchInput()).refreshCommittedRecord();

    expect(loadDailyRecord).toHaveBeenCalledTimes(1);
    expect(mocks.readDocs).not.toHaveBeenCalled();
  });

  it('does no extra read and passes the same record on an unmarked day', async () => {
    const unmarked = splitDay(5, false);
    const loadDailyRecord = vi.fn(async () => unmarked);
    const { fill, completeRun } = renderFill(loadDailyRecord);

    await act(async () => {
      await fill(unmarked);
    });
    expect(await (await batchInput()).refreshRecord()).toBe(unmarked);
    expect(loadDailyRecord).toHaveBeenCalledTimes(2);
    expect(mocks.readDocs).not.toHaveBeenCalled();
    expect(mocks.readDoc).not.toHaveBeenCalled();
    expect(mocks.runClinicalFill.mock.calls[0][0]).toBe(unmarked);
    expect((await batchInput()).record).toBe(unmarked);
    expect(completeRun.mock.calls[0][0]).toBe(unmarked);
  });
});
