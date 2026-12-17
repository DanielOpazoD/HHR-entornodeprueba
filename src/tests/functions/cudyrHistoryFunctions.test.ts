import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const {
  createCudyrHistoryFunctions,
} = require('../../../functions/lib/cudyr/cudyrHistoryFunctions.js');
const evaluation = {
  clinicalEpisodeId: 'episode-test',
  sourceEvaluationId: 'event-test',
  source: 'gestion_camas',
  recordedAt: '2026-10-06T03:00:00-05:00',
  category: 'C2',
  author: 'Autor prueba',
};
const payload = {
  schemaVersion: 1,
  authorityDate: '2026-10-06',
  runId: 'run-test',
  evaluations: [evaluation],
};
const context = { auth: { uid: 'test-user', token: { email: 'test@example.com' } } };

const harness = () => {
  const policy = { schemaVersion: 2, mode: 'preview', clinicalBatchMode: 'enforced', revision: 1 };
  const record = {
    date: payload.authorityDate,
    beds: { R1: { clinicalEpisodeId: 'episode-test', patientName: 'Paciente prueba' } },
    rayenSyncHistory: [
      { id: payload.runId, sourceDate: payload.authorityDate, status: 'applied', policy },
    ],
  };
  const writes: Array<{ path: string; value: Record<string, unknown> }> = [];
  const ref = (path: string) => ({
    path,
    id: path.split('/').at(-1),
    collection: (name: string) => ref(`${path}/${name}`),
    doc: (id: string) => ref(`${path}/${id}`),
  });
  const get = vi.fn(async ({ path }: { path: string }) => {
    const value = path.includes('/dailyRecords/')
      ? record
      : path.endsWith('/rayenImportPolicy')
        ? policy
        : ([...writes].reverse().find(write => write.path === path)?.value ?? null);
    return { exists: !!value, data: () => value };
  });
  const getAll = vi.fn((...refs: { path: string }[]) => Promise.all(refs.map(get)));
  const firestore = {
    collection: (name: string) => ref(name),
    runTransaction: vi.fn(async (callback: (txn: unknown) => Promise<unknown>) => {
      const pending: typeof writes = [];
      const result = await callback({
        getAll,
        create: (reference: { path: string }, value: Record<string, unknown>) =>
          pending.push({ path: reference.path, value }),
        update: (reference: { path: string }, value: Record<string, unknown>) =>
          pending.push({
            path: reference.path,
            value: {
              ...[...writes].reverse().find(write => write.path === reference.path)?.value,
              ...value,
            },
          }),
      });
      writes.push(...pending);
      return result;
    }),
  };
  const resolveRoleForEmail = vi.fn().mockResolvedValue('nurse_hospital');
  const hasCallableClinicalAccess = vi.fn().mockResolvedValue(true);
  const functions = createCudyrHistoryFunctions({
    firestore,
    resolveRoleForEmail,
    hasCallableClinicalAccess,
  });
  return {
    ...functions,
    getAll,
    record,
    policy,
    writes,
    firestore,
    resolveRoleForEmail,
    hasCallableClinicalAccess,
  };
};

describe('CUDYR archive callable boundaries', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each(['complete', 'partial'])('archives under an already settled %s run', async status => {
    const h = harness();
    h.record.rayenSyncHistory[0].status = status;
    expect(await h.archiveCudyrHistorySantiago.run({ data: payload, ...context })).toMatchObject({
      persisted: true,
    });
    expect(h.writes).toHaveLength(1);
  });

  it.each(['complete', 'partial'])(
    'still rejects a changed policy after a %s run',
    async status => {
      const h = harness();
      h.record.rayenSyncHistory[0].status = status;
      h.policy.revision = 2;
      // The persisted run policy is independent of the current settings document.
      h.record.rayenSyncHistory[0].policy = { ...h.policy, revision: 1 };
      await expect(
        h.archiveCudyrHistorySantiago.run({ data: payload, ...context })
      ).rejects.toMatchObject({
        code: 'failed-precondition',
      });
      expect(h.getAll).toHaveBeenCalledTimes(1);
      expect(h.writes).toHaveLength(0);
    }
  );

  it.each(['failed', 'cancelled', 'needs_review'])(
    'does not archive under a %s run',
    async status => {
      const h = harness();
      h.record.rayenSyncHistory[0].status = status;
      await expect(
        h.archiveCudyrHistorySantiago.run({ data: payload, ...context })
      ).rejects.toMatchObject({
        code: 'failed-precondition',
      });
      expect(h.writes).toHaveLength(0);
    }
  );

  it('rereads the full transaction after a concurrent create, but never assumes it succeeded', async () => {
    const h = harness();
    h.firestore.runTransaction.mockRejectedValueOnce(
      Object.assign(new Error('concurrent create'), { code: 6 })
    );
    expect(await h.archiveCudyrHistorySantiago.run({ data: payload, ...context })).toMatchObject({
      persisted: true,
    });
    expect(h.firestore.runTransaction).toHaveBeenCalledTimes(2);
    expect(h.writes).toHaveLength(1);
  });

  const closedTransaction = () =>
    Object.assign(new Error('3 INVALID_ARGUMENT: Transaction is invalid or closed.'), {
      code: 3,
      details: 'Transaction is invalid or closed.',
    });

  it.each(['127.0.0.1:18080', 'localhost:8080'])(
    'starts a fresh transaction after the loopback emulator %s closes one',
    async host => {
      vi.stubEnv('FIRESTORE_EMULATOR_HOST', host);
      const h = harness();
      h.firestore.runTransaction.mockRejectedValueOnce(closedTransaction());
      expect(await h.archiveCudyrHistorySantiago.run({ data: payload, ...context })).toMatchObject({
        persisted: true,
      });
      expect(h.firestore.runTransaction).toHaveBeenCalledTimes(2);
      expect(h.writes).toHaveLength(1);
    }
  );

  it('does not acknowledge a closed transaction after exhausting the bounded retries', async () => {
    vi.stubEnv('FIRESTORE_EMULATOR_HOST', '127.0.0.1:18080');
    const h = harness();
    const error = closedTransaction();
    h.firestore.runTransaction.mockRejectedValue(error);
    await expect(h.archiveCudyrHistorySantiago.run({ data: payload, ...context })).rejects.toBe(
      error
    );
    expect(h.firestore.runTransaction).toHaveBeenCalledTimes(3);
    expect(h.writes).toHaveLength(0);
  });

  it('rechecks authority after the emulator closes a transaction', async () => {
    vi.stubEnv('FIRESTORE_EMULATOR_HOST', '127.0.0.1:18080');
    const h = harness();
    h.record.rayenSyncHistory[0].policy = { ...h.policy };
    h.firestore.runTransaction.mockImplementationOnce(async () => {
      h.policy.revision = 2;
      throw closedTransaction();
    });
    await expect(
      h.archiveCudyrHistorySantiago.run({ data: payload, ...context })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    expect(h.firestore.runTransaction).toHaveBeenCalledTimes(2);
    expect(h.writes).toHaveLength(0);
  });

  it.each(['', 'firestore.googleapis.com:443', '192.168.1.2:8080'])(
    'preserves production error behavior without a loopback emulator (%s)',
    async host => {
      vi.stubEnv('FIRESTORE_EMULATOR_HOST', host);
      const h = harness();
      const error = closedTransaction();
      h.firestore.runTransaction.mockRejectedValueOnce(error);
      await expect(h.archiveCudyrHistorySantiago.run({ data: payload, ...context })).rejects.toBe(
        error
      );
      expect(h.firestore.runTransaction).toHaveBeenCalledTimes(1);
      expect(h.writes).toHaveLength(0);
    }
  );

  it('does not retry an unrelated INVALID_ARGUMENT even in a local emulator', async () => {
    vi.stubEnv('FIRESTORE_EMULATOR_HOST', '127.0.0.1:18080');
    const h = harness();
    const error = Object.assign(new Error('Invalid field path'), { code: 3 });
    h.firestore.runTransaction.mockRejectedValueOnce(error);
    await expect(h.archiveCudyrHistorySantiago.run({ data: payload, ...context })).rejects.toBe(
      error
    );
    expect(h.firestore.runTransaction).toHaveBeenCalledTimes(1);
    expect(h.writes).toHaveLength(0);
  });

  const capture = {
    id: '00000000-0000-4000-8000-000000000001',
    clinicalEpisodeId: 'episode-test',
    sourceRunId: 'run-test',
    observedAt: '2026-10-06T20:00:00.000Z',
    status: 'observed',
    metadataStatus: 'partial',
    part: 0,
    totalParts: 1,
    totalEvaluations: 1,
  };

  it('commits source observations and their capture receipt together', async () => {
    const h = harness();
    const result = await h.archiveCudyrHistorySantiago.run({
      data: { ...payload, capture },
      ...context,
    });
    expect(result.captureReceiptId).toMatch(/^[a-f0-9]{64}$/);
    expect(h.getAll.mock.calls.map((group: unknown[]) => group.length)).toEqual([2, 3]);
    expect(h.writes).toHaveLength(3);
    const receipt = h.writes.find((write: { path: string; value: Record<string, unknown> }) =>
      write.path.includes('/cudyrCaptures/')
    )!.value;
    expect(receipt).toMatchObject({
      censusDate: payload.authorityDate,
      capture,
      observationIds: [result.results[0].id],
      captureContexts: [{ patientName: 'Paciente prueba' }],
    });
    await h.archiveCudyrHistorySantiago.run({ data: { ...payload, capture }, ...context });
    expect(
      h.writes.filter((write: { path: string }) => write.path.includes('/cudyrCaptures/'))
    ).toHaveLength(1);
  });

  it('records an empty or failed source observation without inventing a CUDYR evaluation', async () => {
    const h = harness();
    await h.archiveCudyrHistorySantiago.run({
      data: {
        ...payload,
        evaluations: [],
        capture: {
          ...capture,
          status: 'unavailable',
          metadataStatus: 'unknown',
          totalEvaluations: 0,
        },
      },
      ...context,
    });
    expect(h.writes).toHaveLength(2);
    expect(h.getAll.mock.calls.map((group: unknown[]) => group.length)).toEqual([2, 2]);
    expect(h.writes[0].path).toContain('/cudyrCaptures/');
    expect(h.writes[0].value).toMatchObject({
      observationIds: [],
      capture: { status: 'unavailable' },
    });
  });

  it('rejects conflicting content under the same source capture identity', async () => {
    const h = harness();
    await h.archiveCudyrHistorySantiago.run({ data: { ...payload, capture }, ...context });
    await expect(
      h.archiveCudyrHistorySantiago.run({
        data: { ...payload, evaluations: [{ ...evaluation, category: 'D3' }], capture },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'already-exists' });
    expect(h.writes).toHaveLength(3);
  });

  it.each([
    { totalParts: 2 },
    { part: 1 },
    { totalEvaluations: 2 },
    { status: 'not_observed' },
    { clinicalEpisodeId: 'foreign' },
    { observedAt: '2026-02-30T20:00:00.000Z' },
  ])('rejects an inconsistent capture without storing a partial receipt: %j', async invalid => {
    const h = harness();
    await expect(
      h.archiveCudyrHistorySantiago.run({
        data: { ...payload, capture: { ...capture, ...invalid } },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(h.writes).toHaveLength(0);
  });

  it('rejects contradictory sibling manifests and repeated observations across parts', async () => {
    const h = harness();
    const evaluations = Array.from({ length: 32 }, (_, index) => ({
      ...evaluation,
      sourceEvaluationId: `event-${index}`,
    }));
    await h.archiveCudyrHistorySantiago.run({
      data: {
        ...payload,
        evaluations,
        capture: { ...capture, totalEvaluations: 65, totalParts: 3 },
      },
      ...context,
    });
    const before = h.writes.length;
    await expect(
      h.archiveCudyrHistorySantiago.run({
        data: { ...payload, capture: { ...capture, part: 1, totalEvaluations: 33, totalParts: 2 } },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'already-exists' });
    await expect(
      h.archiveCudyrHistorySantiago.run({
        data: {
          ...payload,
          evaluations,
          capture: { ...capture, part: 1, totalEvaluations: 65, totalParts: 3 },
        },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'already-exists' });
    expect(h.writes).toHaveLength(before);
    await h.archiveCudyrHistorySantiago.run({
      data: {
        ...payload,
        evaluations: evaluations.map(item => ({
          ...item,
          sourceEvaluationId: `${item.sourceEvaluationId}-next`,
        })),
        capture: { ...capture, part: 1, totalEvaluations: 65, totalParts: 3 },
      },
      ...context,
    });
  });

  it('validates complete metadata server-side while allowing a genuinely empty observation', async () => {
    const h = harness();
    await expect(
      h.archiveCudyrHistorySantiago.run({
        data: { ...payload, capture: { ...capture, metadataStatus: 'complete' } },
        ...context,
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(h.writes).toHaveLength(0);
    expect(
      await h.archiveCudyrHistorySantiago.run({
        data: {
          ...payload,
          evaluations: [],
          capture: { ...capture, metadataStatus: 'complete', totalEvaluations: 0 },
        },
        ...context,
      })
    ).toMatchObject({ persisted: true });
  });

  it('binds capture to an authoritative run and episode without modifying the daily census', async () => {
    const h = harness();
    const before = structuredClone(h.record);
    const result = await h.archiveCudyrHistorySantiago.run({ data: payload, ...context });
    expect(result).toMatchObject({ persisted: true, results: [{ status: 'recorded' }] });
    expect(h.record).toEqual(before);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0].path).toMatch(/^hospitals\/hanga_roa\/cudyrHistory\/[a-f0-9]{64}$/);
    expect(h.writes[0].value).toMatchObject({
      censusDate: '2026-10-05',
      firstCapturedBy: 'test@example.com',
      evaluation: { author: 'Autor prueba' },
      captureContexts: [{ patientName: 'Paciente prueba', bedId: 'R1' }],
    });
  });

  it.each(['unauthorized', 'viewer'])(
    'rejects archive by %s before accessing clinical records',
    async role => {
      const h = harness();
      h.resolveRoleForEmail.mockResolvedValue(role);
      await expect(
        h.archiveCudyrHistorySantiago.run({ data: payload, ...context })
      ).rejects.toMatchObject({
        code: 'permission-denied',
      });
      expect(h.firestore.runTransaction).not.toHaveBeenCalled();
    }
  );

  it('rejects an unauthenticated caller', async () => {
    await expect(
      harness().archiveCudyrHistorySantiago.run({ data: payload })
    ).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });

  it.each(['run', 'policy', 'episode'])(
    'rejects mismatched %s without partial archive writes',
    async mismatch => {
      const h = harness();
      if (mismatch === 'run') h.record.rayenSyncHistory[0].status = 'failed';
      if (mismatch === 'policy') h.policy.clinicalBatchMode = 'shadow';
      const request =
        mismatch === 'episode'
          ? { ...payload, evaluations: [evaluation, { ...evaluation, clinicalEpisodeId: 'other' }] }
          : payload;
      await expect(
        h.archiveCudyrHistorySantiago.run({ data: request, ...context })
      ).rejects.toMatchObject({
        code: 'failed-precondition',
      });
      expect(h.writes).toHaveLength(0);
    }
  );

  it('requires clinical read permission independently of authentication', async () => {
    const h = harness();
    h.hasCallableClinicalAccess.mockResolvedValue(false);
    await expect(
      h.readCudyrHistorySantiago.run({ data: { from: '2026-10-01', to: '2026-10-31' }, ...context })
    ).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(h.readCudyrHistorySantiago.run({ data: {} })).rejects.toMatchObject({
      code: 'unauthenticated',
    });
  });

  it('rejects oversized authoritative context atomically instead of creating an unpageable history', async () => {
    const h = harness();
    h.record.beds.R1.patientName = 'x'.repeat(41_000);
    await expect(
      h.archiveCudyrHistorySantiago.run({ data: payload, ...context })
    ).rejects.toMatchObject({
      code: 'resource-exhausted',
    });
    expect(h.writes).toHaveLength(0);
  });
});
