// @vitest-environment node
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { HttpsError } = require('firebase-functions/v2/https');
const { createSantiagoCallable } = require('../../../functions/lib/runtime/santiagoCallable.js');
const {
  createAdminCudyrResultFunctions,
} = require('../../../functions/lib/adminCudyrResultFunctions.js');
const { createMinsalFunctions } = require('../../../functions/lib/minsalFunctions.js');
const {
  createSpecialtyPolicyFunctions,
} = require('../../../functions/lib/specialtyPolicyFunctions.js');
const { createSpecialtyJevFunctions } = require('../../../functions/lib/specialtyJevFunctions.js');
const { createCudyrHistoryFunctions } = require('../../../functions/lib/cudyrHistoryFunctions.js');
const {
  createDailyRecordWriteAuthorityFunctions,
} = require('../../../functions/lib/dailyRecordWriteAuthorityFunctions.js');
const {
  createRayenClinicalEnrichmentFunctions,
} = require('../../../functions/lib/rayenClinicalEnrichmentFunctions.js');
const { createAuthFunctions } = require('../../../functions/lib/auth/authFunctionsFactory.js');

const createStubFirestore = () => {
  const doc = { collection: () => ({ doc: () => doc }) };
  return { collection: () => ({ doc: () => doc }) };
};

afterEach(() => vi.unstubAllEnvs());

describe('Santiago Gen 2 callable factory and Strangler Phase A exports', () => {
  it('adapts (data, context) handlers to native Gen 2 CallableRequest', async () => {
    const handler = vi.fn(async (data, context) => {
      if (data?.reject) {
        throw new HttpsError('permission-denied', 'Denied for synthetic test.');
      }
      return {
        received: data,
        uid: context.auth?.uid,
        header: context.rawRequest?.get?.('x-synthetic'),
      };
    });

    const callable = createSantiagoCallable(handler);
    const result = await callable.run({
      data: { bedId: 'R1' },
      auth: { uid: 'uid-synthetic', token: { email: 'test@hospitalhangaroa.cl' } },
      rawRequest: { get: (name: string) => (name === 'x-synthetic' ? 'ok' : undefined) },
    });

    expect(result).toEqual({
      received: { bedId: 'R1' },
      uid: 'uid-synthetic',
      header: 'ok',
    });
    expect(handler).toHaveBeenCalledOnce();

    await expect(callable.run({ data: { reject: true }, auth: undefined })).rejects.toThrow(
      'Denied for synthetic test.'
    );
  });

  it.each(['demo-hhr-santiago', 'hhr-pruebas'])(
    'binds all 11 Phase A Santiago callables to Gen 2 southamerica-west1 with Appspot identity for %s',
    projectId => {
      vi.stubEnv('GCLOUD_PROJECT', projectId);
      const firestore = createStubFirestore();
      const expectedSa = `${projectId}@appspot.gserviceaccount.com`;

      const adminCudyr = createAdminCudyrResultFunctions({ firestore });
      const minsal = createMinsalFunctions({ firestore });
      const specialtyPolicy = createSpecialtyPolicyFunctions({ firestore });
      const specialtyJev = createSpecialtyJevFunctions({ firestore });
      const cudyrHistory = createCudyrHistoryFunctions({ firestore });
      const writeAuthority = createDailyRecordWriteAuthorityFunctions({ firestore });
      const rayenBatch = createRayenClinicalEnrichmentFunctions({ firestore });
      const authFunctions = createAuthFunctions({ auth: {}, helpers: {} });

      const standard256 = [
        ['setAdminCudyrResultSantiago', adminCudyr.setAdminCudyrResultSantiago],
        ['calculateMinsalStatsSantiago', minsal.calculateMinsalStatsSantiago],
        [
          'setMinsalSpecialtyReclassificationSantiago',
          minsal.setMinsalSpecialtyReclassificationSantiago,
        ],
        ['publishSpecialtyMemorySantiago', specialtyPolicy.publishSpecialtyMemorySantiago],
        ['configureSpecialtyPolicySantiago', specialtyPolicy.configureSpecialtyPolicySantiago],
      ] as const;

      for (const [name, fn] of standard256) {
        expect(fn.__endpoint, name).toMatchObject({
          platform: 'gcfv2',
          region: ['southamerica-west1'],
          serviceAccountEmail: expectedSa,
          availableMemoryMb: 256,
          cpu: 'gcf_gen1',
          concurrency: 1,
          minInstances: 0,
          maxInstances: 10,
          timeoutSeconds: 60,
          callableTrigger: {},
        });
      }

      expect(specialtyJev.requestSpecialtyJevSuggestionSantiago.__endpoint).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: expectedSa,
        availableMemoryMb: 512,
        cpu: 'gcf_gen1',
        concurrency: 1,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 30,
        callableTrigger: {},
        secretEnvironmentVariables: [{ key: 'TYPESAFE_API_KEY' }],
      });

      const highMemory1GiB = [
        ['archiveCudyrHistorySantiago', cudyrHistory.archiveCudyrHistorySantiago],
        ['readCudyrHistorySantiago', cudyrHistory.readCudyrHistorySantiago],
        [
          'saveDailyRecordWithClinicalAuthoritySantiago',
          writeAuthority.saveDailyRecordWithClinicalAuthoritySantiago,
        ],
        [
          'patchDailyRecordWithClinicalAuthoritySantiago',
          writeAuthority.patchDailyRecordWithClinicalAuthoritySantiago,
        ],
        [
          'applyRayenClinicalEnrichmentBatchSantiago',
          rayenBatch.applyRayenClinicalEnrichmentBatchSantiago,
        ],
      ] as const;

      for (const [name, fn] of highMemory1GiB) {
        expect(fn.__endpoint, name).toMatchObject({
          platform: 'gcfv2',
          region: ['southamerica-west1'],
          serviceAccountEmail: expectedSa,
          availableMemoryMb: 1024,
          cpu: 1,
          concurrency: 1,
          minInstances: 0,
          maxInstances: 10,
          timeoutSeconds: 60,
          callableTrigger: {},
        });
      }

      // Strangler Phase A invariant: Gen 1 twins stay untouched for live clients.
      expect(writeAuthority.saveDailyRecordWithClinicalAuthority.__endpoint).toMatchObject({
        platform: 'gcfv1',
        region: ['southamerica-east1'],
        availableMemoryMb: 1024,
      });
      expect(writeAuthority.patchDailyRecordWithClinicalAuthority.__endpoint).toMatchObject({
        platform: 'gcfv1',
        region: ['southamerica-east1'],
        availableMemoryMb: 1024,
      });
      expect(rayenBatch.applyRayenClinicalEnrichmentBatch.__endpoint).toMatchObject({
        platform: 'gcfv1',
        region: ['us-central1', 'southamerica-east1'],
        availableMemoryMb: 1024,
      });

      expect(authFunctions.checkUserRoleSantiago.__endpoint).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: expectedSa,
        availableMemoryMb: 512,
        cpu: 1,
        concurrency: 20,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 60,
        callableTrigger: {},
      });
      expect(authFunctions.syncCurrentUserRoleClaimSantiago.__endpoint).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: expectedSa,
        availableMemoryMb: 256,
        cpu: 'gcf_gen1',
        concurrency: 1,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 60,
        callableTrigger: {},
      });
      // Cloud Run Gen 2 rejects concurrency > 1 with less than 1 full CPU.
      const concurrentCallable = createSantiagoCallable(async () => ({ ok: true }), {
        memory: '256MiB',
        concurrency: 5,
      });
      expect(concurrentCallable.__endpoint).toMatchObject({
        concurrency: 5,
        cpu: 1,
      });
      expect(authFunctions.checkUserRole.__endpoint).toMatchObject({
        platform: 'gcfv1',
        availableMemoryMb: 1024,
      });
    }
  );
});
