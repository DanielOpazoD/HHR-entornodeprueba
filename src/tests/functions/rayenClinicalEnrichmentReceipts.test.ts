import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createClinicalAdminMock,
  createRayenClinicalEnrichmentFunctions,
  digestPayload,
  makeClinicalRecord,
  makeContext,
  makePayload,
  parseClinicalEnrichmentPayload,
} from './rayenClinicalEnrichmentFunctions.test-support';

const createApi = (admin: ReturnType<typeof createClinicalAdminMock>, role = 'nurse_hospital') =>
  createRayenClinicalEnrichmentFunctions({
    firestore: admin.firestore(),
    Timestamp: admin.firestore.Timestamp,
    resolveRoleForEmail: vi.fn().mockResolvedValue(role),
  });

describe('applyRayenClinicalEnrichmentBatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-28T12:00:00.000Z') });
  });
  afterEach(() => vi.useRealTimers());

  it('returns idempotent success before revision checks for the same run and mutation', async () => {
    const remote = makeClinicalRecord();
    const payload = makePayload();
    remote.lastUpdated = '2026-07-28T11:00:00.000Z';
    remote.meta = {
      revision: 8,
      clinicalEnrichmentReceipts: [
        {
          runId: 'run-1',
          mutationId: 'mutation-1',
          canonicalDigest: digestPayload(payload),
          fieldContractVersion: 2,
        },
      ],
    };
    const admin = createClinicalAdminMock(remote, { runStatus: 'complete' });
    const result = await createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
      data: payload,
      ...makeContext(),
    });

    expect(result).toMatchObject({ authorityStatus: 'idempotent' });
    expect(admin.set).not.toHaveBeenCalled();
  });

  it('skips persistence when a new run requests clinical values already stored exactly', async () => {
    const remote = makeClinicalRecord();
    remote.lastUpdated = '2026-07-28T11:00:00.000Z';
    remote.meta = { revision: 8 };
    remote.beds.H2C1 = {
      ...remote.beds.H2C1,
      evaluationScores: { braden: { total: 17 } },
      vitalSigns: { systolic: 120 },
      clinicalSyncCheckpoint: { version: 1, sources: {} },
    };
    const admin = createClinicalAdminMock(remote);
    const payload = {
      ...makePayload(),
      baseRevision: 8,
      expectedLastUpdated: remote.lastUpdated,
    };

    const result = await createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
      data: payload,
      ...makeContext(),
    });

    expect(result).toMatchObject({
      authorityStatus: 'idempotent',
      resultParity: 'matched',
      revision: 8,
      patientWrites: 0,
      historySnapshots: 0,
    });
    expect(admin.set).not.toHaveBeenCalled();
    expect(admin.create).not.toHaveBeenCalled();
  });

  it('rejects a reused mutation id whose canonical digest does not match', async () => {
    const remote = makeClinicalRecord();
    const payload = makePayload();
    remote.meta = {
      revision: 5,
      clinicalEnrichmentReceipts: [
        {
          runId: payload.runId,
          mutationId: payload.mutationId,
          canonicalDigest: 'canonical-digest-from-another-payload',
          fieldContractVersion: 2,
        },
      ],
    };
    const admin = createClinicalAdminMock(remote);

    await expect(
      createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
        data: payload,
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(admin.set).not.toHaveBeenCalled();
    expect(admin.create).not.toHaveBeenCalled();
  });

  it('reports history writes from the transaction attempt that actually commits', async () => {
    const payload = makePayload();
    const committed = makeClinicalRecord();
    committed.beds.H2C1 = {
      ...committed.beds.H2C1,
      evaluationScores: { braden: { total: 17 } },
      vitalSigns: { systolic: 120 },
      clinicalSyncCheckpoint: { version: 1, sources: {} },
    };
    committed.meta = {
      revision: 5,
      clinicalEnrichmentReceipts: [
        {
          runId: payload.runId,
          mutationId: payload.mutationId,
          canonicalDigest: digestPayload(payload),
          fieldContractVersion: 2,
        },
      ],
    };
    const admin = createClinicalAdminMock();
    const committedWithAuthority = {
      ...committed,
      rayenSyncHistory: [admin.runEvent],
    };
    admin.recordGet
      .mockResolvedValueOnce({ exists: true, data: () => admin.authorizedRemoteData })
      .mockResolvedValueOnce({ exists: true, data: () => committedWithAuthority });
    admin.runTransaction.mockImplementation(async callback => {
      await callback(admin.transaction);
      return callback(admin.transaction);
    });

    const result = await createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
      data: payload,
      ...makeContext(),
    });

    expect(result).toMatchObject({
      authorityStatus: 'idempotent',
      patientWrites: 0,
      historySnapshots: 0,
    });
    // The retried transaction first observes the exact committed receipt and returns before
    // consulting mutable policy, so only the transaction attempt that wrote reads authority.
    expect(admin.policyGet).toHaveBeenCalledTimes(1);
    expect(admin.recordGet).toHaveBeenCalledTimes(2);
  });

  it('orders digest targets with deterministic UTF-16 code units', () => {
    const payload = makePayload();
    payload.patches = [
      { ...payload.patches[0], bedId: 'á' },
      { ...payload.patches[0], bedId: 'Z' },
    ];

    expect(parseClinicalEnrichmentPayload(payload).patches).toMatchObject([
      { bedId: 'Z' },
      { bedId: 'á' },
    ]);
  });

  it('keeps one snapshot when the same run is retried with a new mutation id', async () => {
    const remote = makeClinicalRecord();
    const payload = makePayload();
    remote.meta = {
      revision: 5,
      clinicalEnrichmentReceipts: [
        {
          runId: 'run-1',
          mutationId: 'mutation-original',
          canonicalDigest: digestPayload(payload),
          fieldContractVersion: 2,
        },
      ],
    };
    const admin = createClinicalAdminMock(remote);

    const result = await createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
      data: payload,
      ...makeContext(),
    });

    expect(result).toMatchObject({ authorityStatus: 'idempotent', revision: 5 });
    expect(admin.historyDoc).not.toHaveBeenCalled();
    expect(admin.set).not.toHaveBeenCalled();
  });
});
