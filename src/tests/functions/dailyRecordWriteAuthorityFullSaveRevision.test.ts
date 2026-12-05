// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAdminMock,
  createDailyRecordWriteAuthorityFunctions,
  makeContext,
  makeRecord,
} from '@/tests/functions/dailyRecordWriteAuthorityFunctions.test-support';

// Freeze only Date: the callable guards and fixtures must share the same instant.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-05-13T12:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('dailyRecordWriteAuthorityFunctions full save revisions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects full saves when baseRevision is stale even if expectedLastUpdated matches', async () => {
    const { admin, set } = createAdminMock({
      remoteData: {
        ...makeRecord(),
        lastUpdated: '2026-05-13T10:00:00.000Z',
        meta: { revision: 9 },
      },
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          date: '2026-05-13',
          expectedLastUpdated: '2026-05-13T10:00:00.000Z',
          mode: 'enforced',
          origin: 'direct_save',
          syncContract: {
            expectedVersion: '2026-05-13T10:00:00.000Z',
            baseRevision: 8,
            changedPaths: ['*'],
            mutationId: 'stale-full-save-mutation',
          },
          record: makeRecord(),
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'aborted',
      message: expect.stringContaining('revision_mismatch'),
    });

    expect(set).not.toHaveBeenCalled();
  });

  it('treats a null baseRevision as absent while preserving the timestamp guard', async () => {
    const remote = {
      ...makeRecord(),
      lastUpdated: '2026-05-13T10:00:00.000Z',
      meta: { revision: 9 },
    };
    const { admin, docRef, set } = createAdminMock({ remoteData: remote });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          date: remote.date,
          expectedLastUpdated: remote.lastUpdated,
          mode: 'enforced',
          origin: 'direct_save',
          syncContract: {
            expectedVersion: remote.lastUpdated,
            baseRevision: null,
            changedPaths: ['*'],
            mutationId: 'null-base-revision-mutation',
          },
          record: remote,
        },
        ...makeContext(),
      })
    ).resolves.toMatchObject({ success: true, revision: 10 });

    expect(set).toHaveBeenCalledWith(
      docRef,
      expect.objectContaining({ meta: expect.objectContaining({ revision: 10 }) })
    );
  });

  it('rejects a nurse full save after the editing window closes', async () => {
    vi.setSystemTime(new Date('2026-05-16T12:00:00.000Z'));
    const staleTimestamp = Date.parse('2026-05-13T00:00:00.000Z');
    const remote = { ...makeRecord(), dateTimestamp: staleTimestamp };
    const { admin, set } = createAdminMock({ remoteData: remote });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('nurse_hospital'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: { date: remote.date, record: remote },
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });

    expect(set).not.toHaveBeenCalled();
  });

  it('rejects structural full saves from roles with scoped write permissions', async () => {
    const remote = { ...makeRecord(), dateTimestamp: Date.now() };
    const { admin, set } = createAdminMock({ remoteData: remote });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('doctor_urgency'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          date: remote.date,
          record: {
            ...remote,
            beds: { R1: { ...remote.beds.R1, patientName: 'Cambio no autorizado' } },
          },
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'permission-denied' });

    expect(set).not.toHaveBeenCalled();
  });
});
