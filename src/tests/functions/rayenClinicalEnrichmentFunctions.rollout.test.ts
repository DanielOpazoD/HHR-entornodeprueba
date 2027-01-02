import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createClinicalAdminMock,
  createRayenClinicalEnrichmentFunctions,
  makeClinicalRecord,
  makeContext,
  makePayload,
} from './rayenClinicalEnrichmentFunctions.test-support';

const createApi = (admin: ReturnType<typeof createClinicalAdminMock>, role = 'nurse_hospital') =>
  createRayenClinicalEnrichmentFunctions({
    firestore: admin.firestore(),
    Timestamp: admin.firestore.Timestamp,
    resolveRoleForEmail: vi.fn().mockResolvedValue(role),
  });

describe('applyRayenClinicalEnrichmentBatch rollout authority', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-28T12:00:00.000Z') });
  });
  afterEach(() => vi.useRealTimers());

  it('rejects a batch whose requested mode differs from the global policy', async () => {
    const admin = createClinicalAdminMock(undefined, { clinicalBatchMode: 'shadow' });

    await expect(
      createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
        data: makePayload(),
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(admin.policyGet).toHaveBeenCalledTimes(1);
    expect(admin.recordGet).toHaveBeenCalledTimes(1);
    expect(admin.set).not.toHaveBeenCalled();
  });

  it('rejects retired auto policy schema before writing', async () => {
    const admin = createClinicalAdminMock(undefined, { importMode: 'auto' });

    await expect(
      createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
        data: makePayload(),
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(admin.set).not.toHaveBeenCalled();
  });

  it('rejects a batch when its run did not freeze an authoritative policy', async () => {
    const admin = createClinicalAdminMock(undefined, { runPolicy: 'missing' });

    await expect(
      createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
        data: makePayload(),
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(admin.set).not.toHaveBeenCalled();
  });

  it('rejects a batch that omits authorityDate (retired runtime-v1)', async () => {
    const admin = createClinicalAdminMock();
    const { authorityDate: _authorityDate, ...runtimeV1Payload } = makePayload();
    void _authorityDate;

    await expect(
      createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
        data: runtimeV1Payload,
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(admin.set).not.toHaveBeenCalled();
  });

  it('rejects legacy v1 global policy schema before writing', async () => {
    const admin = createClinicalAdminMock(undefined, { policySchemaVersion: 1 });

    await expect(
      createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
        data: makePayload(),
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(admin.set).not.toHaveBeenCalled();
  });

  it.each(['complete', 'partial', 'failed'] as const)(
    'rejects a new mutation after its synchronization run becomes %s',
    async runStatus => {
      const admin = createClinicalAdminMock(undefined, { runStatus });

      await expect(
        createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
          data: makePayload(),
          ...makeContext(),
        })
      ).rejects.toMatchObject({ code: 'failed-precondition' });
      expect(admin.set).not.toHaveBeenCalled();
    }
  );

  it('rejects a batch after the global policy revision changes', async () => {
    const remote = makeClinicalRecord();
    Object.assign(remote, {
      rayenSyncHistory: [
        {
          id: 'run-1',
          sourceDate: '2026-07-28',
          startedAt: '2026-07-28T09:59:00.000Z',
          by: 'nurse@example.com',
          status: 'applied',
          policy: { mode: 'preview', clinicalBatchMode: 'enforced', revision: 6 },
        },
      ],
    });
    const admin = createClinicalAdminMock(remote, {
      policyRevision: 7,
      runPolicy: 'missing',
    });

    await expect(
      createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({
        data: makePayload(),
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(admin.set).not.toHaveBeenCalled();
  });

  it('rejects authenticated viewers before reading or writing clinical data', async () => {
    const admin = createClinicalAdminMock();

    await expect(
      createApi(admin, 'viewer').applyRayenClinicalEnrichmentBatchSantiago.run({
        data: makePayload(),
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect(admin.get).not.toHaveBeenCalled();
    expect(admin.set).not.toHaveBeenCalled();
    expect(admin.telemetryAdd).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failure', errorCode: 'permission-denied' })
    );
  });

  it('rejects unauthenticated callers without emitting telemetry', async () => {
    const admin = createClinicalAdminMock();

    await expect(
      createApi(admin).applyRayenClinicalEnrichmentBatchSantiago.run({ data: makePayload() })
    ).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(admin.get).not.toHaveBeenCalled();
    expect(admin.set).not.toHaveBeenCalled();
    expect(admin.telemetryAdd).not.toHaveBeenCalled();
  });
});
