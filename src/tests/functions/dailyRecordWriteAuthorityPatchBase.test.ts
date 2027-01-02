import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reconstructAuthorityPatchResponse } from '@/services/storage/firestore/dailyRecordAuthorityDeltaReconstructor';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import {
  createAdminMock,
  createDailyRecordWriteAuthorityFunctions,
  makeContext,
  makeRecord,
} from '@/tests/functions/dailyRecordWriteAuthorityFunctions.test-support';

const date = '2026-05-13';
const currentVersion = '2026-05-13T12:00:00.000Z';
const patch = { 'beds.R1.pathology': 'CAMBIO SINTETICO' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(currentVersion) });
});
afterEach(() => vi.useRealTimers());
const setup = (remoteChanges: Record<string, unknown> = {}, role = 'admin') => {
  const mock = createAdminMock({
    remoteData: {
      ...makeRecord(),
      lastUpdated: currentVersion,
      meta: { revision: 2, lastMutationId: 'synthetic-other' },
      ...remoteChanges,
    },
  });
  const api = createDailyRecordWriteAuthorityFunctions({
    firestore: mock.admin.firestore(),
    Timestamp: mock.admin.firestore.Timestamp,
    resolveRoleForEmail: vi.fn().mockResolvedValue(role),
  });
  return {
    ...mock,
    write: (input: Record<string, unknown>) =>
      api.patchDailyRecordWithClinicalAuthoritySantiago.run({
        data: { date, patch, ...input },
        ...makeContext(),
      }),
  };
};

describe('ordinary authority patch requires a verifiable base', () => {
  it.each([
    ['omitted base', {}],
    ['empty base', { expectedLastUpdated: '', syncContract: { baseRevision: '' } }],
    ['invalid revision without timestamp', { syncContract: { baseRevision: 'invalid' } }],
    ['future timestamp without a revision', { expectedLastUpdated: '2026-05-13T13:00:00.000Z' }],
  ])('refuses %s without changing remote data', async (_label, input) => {
    const { write, update, set, historySet } = setup();
    await expect(write(input)).rejects.toBeDefined();
    expect(update).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(historySet).not.toHaveBeenCalled();
  });

  it('refuses a timestamp-only write when the stored day has no timestamp', async () => {
    const { write, update, set } = setup({ lastUpdated: undefined, meta: undefined });
    await expect(write({ expectedLastUpdated: currentVersion })).rejects.toBeDefined();
    expect(update).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it.each([
    ['matching timestamp for an existing client', { expectedLastUpdated: currentVersion }],
    ['matching revision', { syncContract: { baseRevision: 2, mutationId: 'synthetic-next' } }],
    ['numeric legacy revision', { syncContract: { baseRevision: '2' } }],
  ])('accepts %s once', async (_label, input) => {
    const { write, update } = setup();
    await expect(write(input)).resolves.toMatchObject({ success: true });
    expect(update).toHaveBeenCalledOnce();
  });

  it.each(
    [false, true, [], [0], {}, ' ', '0x0', -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map(value => [
      value,
    ])
  )('does not infer a legacy revision from %p', async baseRevision => {
    const { write, update, set } = setup({ meta: undefined });
    await expect(write({ syncContract: { baseRevision } })).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringContaining('base_required'),
    });
    expect(update).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('supports a legacy stored day through an explicit initial revision', async () => {
    const { write, update } = setup({ lastUpdated: undefined, meta: undefined });
    await expect(write({ syncContract: { baseRevision: 0 } })).resolves.toMatchObject({
      success: true,
      revision: 1,
    });
    expect(update).toHaveBeenCalledOnce();
  });

  it('recognizes a confirmed replay without writing even if its original base is absent', async () => {
    const { write, update, set } = setup();
    await expect(write({ syncContract: { mutationId: 'synthetic-other' } })).resolves.toMatchObject(
      { success: true, authorityStatus: 'idempotent', revision: 2 }
    );
    expect(update).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('returns compact recordState.delta when responseMode is delta and reconstructs the exact full record', async () => {
    const baseRecord = {
      ...makeRecord(),
      lastUpdated: currentVersion,
      meta: { revision: 2, lastMutationId: 'synthetic-other' },
    };
    // Add realistic extra beds so the full-vs-delta wire difference is exercised directly.
    for (let i = 2; i <= 18; i += 1) {
      baseRecord.beds[`R${i}`] = {
        ...baseRecord.beds.R1,
        bedId: `R${i}`,
        patientName: `PACIENTE SINTETICO ${i}`,
        rut: `${10 + i}.111.111-1`,
        clinicalEpisodeId: `ep-synthetic-${i}`,
        pathology: `DIAGNOSTICO CLINICO EXTENSO DE PRUEBA ${i} `.repeat(8),
      };
    }

    const fullSetup = setup({ beds: structuredClone(baseRecord.beds) });
    const deltaSetup = setup({ beds: structuredClone(baseRecord.beds) });
    const commonInput = {
      expectedLastUpdated: currentVersion,
      syncContract: {
        baseRevision: 2,
        expectedVersion: currentVersion,
        mutationId: 'synthetic-delta-1',
        changedPaths: ['beds.R1.pathology'],
      },
    };

    const fullResponse = await fullSetup.write(commonInput);
    const deltaResponse = await deltaSetup.write({ ...commonInput, responseMode: 'delta' });

    expect(fullResponse.recordState?.record).toBeDefined();
    expect(deltaResponse.recordState?.record).toBeUndefined();
    expect(deltaResponse.recordState?.delta).toEqual({
      baseRevision: 2,
      baseLastUpdated: currentVersion,
      values: { 'beds.R1.pathology': 'CAMBIO SINTETICO' },
    });

    const fullBytes = Buffer.byteLength(JSON.stringify(fullResponse), 'utf8');
    const deltaBytes = Buffer.byteLength(JSON.stringify(deltaResponse), 'utf8');
    expect(deltaBytes).toBeLessThan(fullBytes * 0.35);

    const reconstructed = reconstructAuthorityPatchResponse(
      deltaResponse,
      asStoredDailyRecordShape(baseRecord)
    );
    expect(reconstructed.recordState?.record).toEqual({
      ...fullResponse.recordState?.record,
      lastUpdated: deltaResponse.recordState?.lastUpdated,
      meta: deltaResponse.recordState?.meta,
    });
  });

  it('falls back to full recordState.record on dryRun, idempotent replay, or timestamp-only base', async () => {
    const dryRunSetup = setup();
    const dryRunResponse = await dryRunSetup.write({
      dryRun: true,
      responseMode: 'delta',
      expectedLastUpdated: currentVersion,
      syncContract: { baseRevision: 2, mutationId: 'synthetic-dry-1' },
    });
    expect(dryRunResponse.recordState?.record).toBeDefined();
    expect(dryRunResponse.recordState?.delta).toBeUndefined();

    const replaySetup = setup();
    const replayResponse = await replaySetup.write({
      responseMode: 'delta',
      syncContract: { mutationId: 'synthetic-other' },
    });
    expect(replayResponse.authorityStatus).toBe('idempotent');
    expect(replayResponse.recordState?.record).toBeDefined();
    expect(replayResponse.recordState?.delta).toBeUndefined();

    const timestampOnlySetup = setup();
    const timestampOnlyResponse = await timestampOnlySetup.write({
      responseMode: 'delta',
      expectedLastUpdated: currentVersion,
    });
    expect(timestampOnlyResponse.recordState?.record).toBeDefined();
    expect(timestampOnlyResponse.recordState?.delta).toBeUndefined();
  });
});

describe('Rayen census checkpoint', () => {
  const event = {
    id: 'sync',
    sourceDate: date,
    startedAt: currentVersion,
    by: 'test',
    status: 'applied',
  };
  const rayenSync = { runId: event.id, at: event.startedAt, by: event.by, status: event.status };
  const patch = { rayenSync, rayenSyncHistory: [event] };
  const input = {
    patch,
    expectedLastUpdated: currentVersion,
    responseMode: 'delta',
    syncContract: { baseRevision: 2, mutationId: 'sync-stamp' },
  };

  it('commits only the stamp, keeps prior evidence and returns the exact delta for nursing', async () => {
    const previous = {
      ...event,
      id: 'earlier',
      startedAt: '2026-05-13T11:00:00.000Z',
      status: 'complete',
    };
    const { write, update, historySet, transaction } = setup(
      { dateTimestamp: Date.parse(date), rayenSyncHistory: [previous] },
      'nurse_hospital'
    );
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(currentVersion));
    try {
      const values = { rayenSync, rayenSyncHistory: [event, previous] };
      await expect(write(input)).resolves.toMatchObject({
        success: true,
        revision: 3,
        recordState: { delta: { baseRevision: 2, baseLastUpdated: currentVersion, values } },
      });
      expect(transaction.getAll).toHaveBeenCalledOnce();
      expect(update).toHaveBeenCalledOnce();
      expect(update.mock.calls[0][1]).toEqual({
        ...values,
        date,
        lastUpdated: expect.anything(),
        meta: expect.objectContaining({ revision: 3 }),
      });
      expect(historySet).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ['stale revision', { syncContract: { baseRevision: 1 } }],
    ['missing revision', { syncContract: {} }],
    ['future clock', { expectedLastUpdated: '2026-05-13T13:00:00.000Z' }],
    ['stale date', { expectedLastUpdated: '2026-05-13T11:00:00.000Z' }],
    ['mixed paths', { patch: { ...patch, 'beds.R1.pathology': 'blocked' } }],
    [
      'different day',
      { patch: { ...patch, rayenSyncHistory: [{ ...event, sourceDate: '2026-05-12' }] } },
    ],
    ['extra history', { patch: { ...patch, rayenSyncHistory: [event, event] } }],
    [
      'terminal event',
      { patch: { ...patch, rayenSyncHistory: [{ ...event, status: 'complete' }] } },
    ],
  ])('refuses %s without writing', async (_, change) => {
    const { write, update } = setup();
    await expect(write({ ...input, ...change })).rejects.toBeDefined();
    expect(update).not.toHaveBeenCalled();
  });
  it.each(['doctor', 'nurse_hospital'])('keeps the day closed for %s', async role => {
    const { write, update } = setup({ dateTimestamp: Date.parse(date) }, role);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-05-17'));
    try {
      await expect(write(input)).rejects.toMatchObject({ code: 'permission-denied' });
      expect(update).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
});
