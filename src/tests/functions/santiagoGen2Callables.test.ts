import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { HttpsError } = require('firebase-functions/v2/https');
const {
  createSantiagoCallable,
  resolveEnforceAppCheck,
} = require('../../../functions/lib/runtime/santiagoCallable.js');
const {
  createAdminCudyrResultFunctions,
} = require('../../../functions/lib/cudyr/adminCudyrResultFunctions.js');
const { createMinsalFunctions } = require('../../../functions/lib/minsal/minsalFunctions.js');
const {
  createSpecialtyPolicyFunctions,
} = require('../../../functions/lib/specialty/specialtyPolicyFunctions.js');
const {
  createSpecialtyJevFunctions,
} = require('../../../functions/lib/specialty/specialtyJevFunctions.js');
const {
  createCudyrHistoryFunctions,
} = require('../../../functions/lib/cudyr/cudyrHistoryFunctions.js');
const {
  createDailyRecordWriteAuthorityFunctions,
} = require('../../../functions/lib/daily-record/dailyRecordWriteAuthorityFunctions.js');
const {
  createRayenClinicalEnrichmentFunctions,
} = require('../../../functions/lib/rayen/rayenClinicalEnrichmentFunctions.js');
const { createAuthFunctions } = require('../../../functions/lib/auth/authFunctionsFactory.js');
const {
  createClinicalDocumentPdfRenderFunctions,
} = require('../../../functions/lib/clinical-documents/clinicalDocumentPdfRenderFunctions.js');
const {
  createMedicalHandoffSpreadsheetFunctions,
} = require('../../../functions/lib/handoff/medicalHandoffSpreadsheetFunctions.js');
const {
  createClinicalChecklistFunctions,
} = require('../../../functions/lib/checklists/checklistFunctions.js');
const {
  createDailyRecordRestoreFunctions,
} = require('../../../functions/lib/daily-record/dailyRecordRestoreFunctions.js');
const {
  createPrescriptionAccessFunctions,
} = require('../../../functions/lib/prescriptions/prescriptionAccessFunctions.js');
const {
  createDocumentScannerFunctions,
} = require('../../../functions/lib/document-scanner/documentScannerFunctions.js');
const { createAccountFunctions } = require('../../../functions/lib/accounts/accountFunctions.js');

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

  it('gates App Check enforcement behind HHR_ENFORCE_APP_CHECK and per-callable overrides', async () => {
    expect(resolveEnforceAppCheck(undefined)).toBe(false);
    expect(resolveEnforceAppCheck(true)).toBe(true);
    expect(resolveEnforceAppCheck(false)).toBe(false);

    vi.stubEnv('HHR_ENFORCE_APP_CHECK', 'true');
    expect(resolveEnforceAppCheck(undefined)).toBe(true);
    expect(resolveEnforceAppCheck(false)).toBe(false);

    const handler = vi.fn(async () => ({ ok: true }));
    const enforcedCallable = createSantiagoCallable(handler);
    let statusCode = 0;
    let body: unknown;
    const req = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      header(name: string) {
        return this.headers[name.toLowerCase() as keyof typeof this.headers];
      },
      body: { data: {} },
    };
    const res = Object.assign(new EventEmitter(), {
      setHeader: vi.fn(),
      getHeader: vi.fn(),
      status(code: number) {
        statusCode = code;
        return this;
      },
      send(payload: unknown) {
        body = payload;
        return this;
      },
      end: vi.fn(),
    });

    await enforcedCallable(req, res);
    expect(statusCode).toBe(401);
    expect(body).toEqual({
      error: { message: 'Unauthenticated', status: 'UNAUTHENTICATED' },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('enforces the canonical Santiago CORS origin allowlist on Gen 2 callables and locks deploy previews by default', async () => {
    const runPreflight = async (origin: string) => {
      const callable = createSantiagoCallable(async () => ({ ok: true }));
      const headers = new Map<string, string>();
      const req = {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
        },
        header(name: string) {
          return this.headers[name.toLowerCase() as keyof typeof this.headers];
        },
      };
      const res = Object.assign(new EventEmitter(), {
        statusCode: 200,
        setHeader: vi.fn((key: string, value: string) => {
          headers.set(key.toLowerCase(), String(value));
        }),
        getHeader: vi.fn((key: string) => headers.get(key.toLowerCase())),
        end: vi.fn(function (this: EventEmitter) {
          this.emit('finish');
        }),
      });

      await callable(req, res);
      return headers.get('access-control-allow-origin');
    };

    expect(await runPreflight('https://hhr-hospitalizados.app')).toBe(
      'https://hhr-hospitalizados.app'
    );
    expect(await runPreflight('https://testinghhr.netlify.app')).toBe(
      'https://testinghhr.netlify.app'
    );
    expect(await runPreflight('https://deploy-preview-99--testinghhr.netlify.app')).toBeUndefined();
    expect(await runPreflight('https://evil.example')).toBeUndefined();

    vi.stubEnv('HHR_ALLOW_PREVIEW_FUNCTION_ORIGINS', 'true');
    expect(await runPreflight('https://deploy-preview-99--testinghhr.netlify.app')).toBe(
      'https://deploy-preview-99--testinghhr.netlify.app'
    );
    expect(await runPreflight('https://evil.example')).toBeUndefined();
  });

  it('enforces the same Santiago CORS allowlist on signInWithRutSantiago', async () => {
    const runSignInPreflight = async (origin: string) => {
      const accounts = createAccountFunctions({});
      const headers = new Map<string, string>();
      const req = {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': 'POST',
        },
        header(name: string) {
          return this.headers[name.toLowerCase() as keyof typeof this.headers];
        },
      };
      const res = Object.assign(new EventEmitter(), {
        statusCode: 200,
        setHeader: vi.fn((key: string, value: string) => {
          headers.set(key.toLowerCase(), String(value));
        }),
        getHeader: vi.fn((key: string) => headers.get(key.toLowerCase())),
        end: vi.fn(function (this: EventEmitter) {
          this.emit('finish');
        }),
      });

      await accounts.signInWithRutSantiago(req, res);
      return headers.get('access-control-allow-origin');
    };

    expect(await runSignInPreflight('https://hhr-hospitalizados.app')).toBe(
      'https://hhr-hospitalizados.app'
    );
    expect(
      await runSignInPreflight('https://deploy-preview-99--testinghhr.netlify.app')
    ).toBeUndefined();
    expect(await runSignInPreflight('https://evil.example')).toBeUndefined();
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
        ['archiveCudyrHistorySantiago', cudyrHistory.archiveCudyrHistorySantiago, 10],
        ['readCudyrHistorySantiago', cudyrHistory.readCudyrHistorySantiago, 20],
        [
          'saveDailyRecordWithClinicalAuthoritySantiago',
          writeAuthority.saveDailyRecordWithClinicalAuthoritySantiago,
          10,
        ],
        [
          'patchDailyRecordWithClinicalAuthoritySantiago',
          writeAuthority.patchDailyRecordWithClinicalAuthoritySantiago,
          20,
        ],
        [
          'applyRayenClinicalEnrichmentBatchSantiago',
          rayenBatch.applyRayenClinicalEnrichmentBatchSantiago,
          10,
        ],
      ] as const;

      for (const [name, fn, expectedConcurrency] of highMemory1GiB) {
        expect(fn.__endpoint, name).toMatchObject({
          platform: 'gcfv2',
          region: ['southamerica-west1'],
          serviceAccountEmail: expectedSa,
          availableMemoryMb: 1024,
          cpu: 1,
          concurrency: expectedConcurrency,
          minInstances: 0,
          maxInstances: 10,
          timeoutSeconds: 60,
          callableTrigger: {},
        });
      }

      // Phase C Block 2 invariant: clinical authority, CUDYR history, Rayen batch & role Gen 1 twins retired.
      expect(writeAuthority.saveDailyRecordWithClinicalAuthority).toBeUndefined();
      expect(writeAuthority.patchDailyRecordWithClinicalAuthority).toBeUndefined();
      expect(rayenBatch.applyRayenClinicalEnrichmentBatch).toBeUndefined();
      expect(cudyrHistory.archiveCudyrHistory).toBeUndefined();
      expect(cudyrHistory.readCudyrHistory).toBeUndefined();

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
      expect(authFunctions.checkUserRole).toBeUndefined();
      expect(authFunctions.setUserRole).toBeUndefined();
      expect(authFunctions.syncCurrentUserRoleClaim).toBeUndefined();
      expect(authFunctions.onUserCreated).toBeUndefined();

      // Wave 2 / Wave 3 / Wave 4 Santiago Gen 2 callables.
      const pdfRender = createClinicalDocumentPdfRenderFunctions({
        resolveRoleForEmail: async () => 'admin',
      });
      const handoffSheet = createMedicalHandoffSpreadsheetFunctions({
        resolveRoleForEmail: async () => 'admin',
      });
      const checklists = createClinicalChecklistFunctions({
        firestore,
        resolveRoleForEmail: async () => 'admin',
      });
      const restore = createDailyRecordRestoreFunctions({
        firestore,
        Timestamp: {},
        resolveRoleForEmail: async () => 'admin',
      });
      const prescriptions = createPrescriptionAccessFunctions({
        firestore,
        storage: {},
        resolveRoleForEmail: async () => 'admin',
      });
      const scanner = createDocumentScannerFunctions({
        firestore,
        storage: {},
        resolveRoleForEmail: async () => 'admin',
        validatePin: async () => {},
        resolvePatientOption: async () => null,
      });
      const accounts = createAccountFunctions({});

      expect(checklists.clinicalChecklistsSantiago.__endpoint).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: expectedSa,
        availableMemoryMb: 256,
        cpu: 1,
        concurrency: 10,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 60,
        callableTrigger: {},
      });

      const wave2Standard256 = [
        ['setUserRoleSantiago', authFunctions.setUserRoleSantiago],
        [
          'validatePrescriptionAccessPinSantiago',
          prescriptions.validatePrescriptionAccessPinSantiago,
        ],
        [
          'listPrescriptionUploadPatientOptionsSantiago',
          prescriptions.listPrescriptionUploadPatientOptionsSantiago,
        ],
        [
          'listPrescriptionUploadReadonlyRecordsSantiago',
          prescriptions.listPrescriptionUploadReadonlyRecordsSantiago,
        ],
        ['setPrescriptionAccessPinSantiago', prescriptions.setPrescriptionAccessPinSantiago],
        ['listScannedDocumentsSantiago', scanner.listScannedDocumentsSantiago],
        ['confirmScannedDocumentUploadedSantiago', scanner.confirmScannedDocumentUploadedSantiago],
        ['createNursingAccountSantiago', accounts.createNursingAccountSantiago],
        ['listNursingAccountsSantiago', accounts.listNursingAccountsSantiago],
        ['manageNursingAccountSantiago', accounts.manageNursingAccountSantiago],
        ['enableIndividualAccountsSantiago', accounts.enableIndividualAccountsSantiago],
        ['activateNursingAccountSantiago', accounts.activateNursingAccountSantiago],
        ['requestNursingPasswordRecoverySantiago', accounts.requestNursingPasswordRecoverySantiago],
        ['resetNursingPasswordSantiago', accounts.resetNursingPasswordSantiago],
        ['changeNursingPasswordSantiago', accounts.changeNursingPasswordSantiago],
      ] as const;

      for (const [name, fn] of wave2Standard256) {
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

      expect(handoffSheet.openMedicalHandoffSpreadsheetSantiago.__endpoint).toMatchObject({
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
        secretEnvironmentVariables: [
          { key: 'MEDICAL_HANDOFF_APPS_SCRIPT_URL' },
          { key: 'MEDICAL_HANDOFF_SHARED_SECRET' },
        ],
      });

      expect(prescriptions.submitPrescriptionPhotoSantiago.__endpoint).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: expectedSa,
        availableMemoryMb: 512,
        cpu: 'gcf_gen1',
        concurrency: 1,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 60,
        callableTrigger: {},
      });

      expect(scanner.submitScannedDocumentSantiago.__endpoint).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: expectedSa,
        availableMemoryMb: 512,
        cpu: 'gcf_gen1',
        concurrency: 1,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 120,
        callableTrigger: {},
      });

      expect(pdfRender.renderClinicalDocumentPdfFromHtmlSantiago.__endpoint).toMatchObject({
        platform: 'gcfv2',
        region: ['southamerica-west1'],
        serviceAccountEmail: expectedSa,
        availableMemoryMb: 1024,
        cpu: 1,
        concurrency: 1,
        minInstances: 0,
        maxInstances: 10,
        timeoutSeconds: 120,
        callableTrigger: {},
      });

      for (const [name, fn] of [
        ['previewDailyRecordRestoreSantiago', restore.previewDailyRecordRestoreSantiago],
        ['restoreDailyRecordSantiago', restore.restoreDailyRecordSantiago],
      ] as const) {
        expect(fn.__endpoint, name).toMatchObject({
          platform: 'gcfv2',
          region: ['southamerica-west1'],
          serviceAccountEmail: expectedSa,
          availableMemoryMb: 1024,
          cpu: 1,
          concurrency: 1,
          minInstances: 0,
          maxInstances: 10,
          timeoutSeconds: 540,
          callableTrigger: {},
        });
      }

      // Phase C Block 1 & Wave 4 invariants: retired Gen 1 twins are no longer exported.
      expect(adminCudyr.setAdminCudyrResult).toBeUndefined();
      expect(minsal.calculateMinsalStats).toBeUndefined();
      expect(minsal.setMinsalSpecialtyReclassification).toBeUndefined();
      expect(specialtyPolicy.publishSpecialtyMemory).toBeUndefined();
      expect(specialtyPolicy.configureSpecialtyPolicy).toBeUndefined();
      expect(specialtyJev.requestSpecialtyJevSuggestion).toBeUndefined();
      expect(checklists.clinicalChecklists).toBeUndefined();
      expect(restore.previewDailyRecordRestore).toBeUndefined();
      expect(restore.restoreDailyRecord).toBeUndefined();
      expect(pdfRender.renderClinicalDocumentPdfFromHtml).toBeUndefined();
      expect(handoffSheet.openMedicalHandoffSpreadsheet).toBeUndefined();
      expect(prescriptions.validatePrescriptionAccessPin).toBeUndefined();
      expect(prescriptions.submitPrescriptionPhoto).toBeUndefined();
      expect(scanner.submitScannedDocument).toBeUndefined();
      expect(scanner.listScannedDocuments).toBeUndefined();
      expect(scanner.confirmScannedDocumentUploaded).toBeUndefined();
      expect(accounts.signInWithRut).toBeUndefined();
      expect(accounts.createNursingAccount).toBeUndefined();
      expect(accounts.listNursingAccounts).toBeUndefined();
      expect(accounts.manageNursingAccount).toBeUndefined();
      expect(accounts.enableIndividualAccounts).toBeUndefined();
      expect(accounts.activateNursingAccount).toBeUndefined();
      expect(accounts.requestNursingPasswordRecovery).toBeUndefined();
      expect(accounts.resetNursingPassword).toBeUndefined();
      expect(accounts.changeNursingPassword).toBeUndefined();
      expect(accounts.deliverNursingPasswordRecovery).toBeUndefined();
      expect(accounts.deliverNursingPasswordRecoverySantiago).toBeDefined();
    }
  );

  it('rejects role === unauthorized in authenticateSantiagoRequest even when allowedRoles is omitted', async () => {
    const {
      authenticateSantiagoRequest,
    } = require('../../../functions/lib/http/santiagoHttpBoundary.js');
    const req = {
      headers: { authorization: 'Bearer synthetic-token' },
    };
    const revoked = await authenticateSantiagoRequest(req, {
      verifyIdToken: vi.fn().mockRejectedValue(new Error('auth/id-token-revoked')),
      resolveRoleForEmail: vi.fn(),
    });
    expect(revoked).toMatchObject({ ok: false, status: 401 });

    const unauthorized = await authenticateSantiagoRequest(req, {
      verifyIdToken: vi.fn().mockResolvedValue({ uid: 'u-1', email: 'removed@hospital.test' }),
      resolveRoleForEmail: vi.fn().mockResolvedValue('unauthorized'),
    });
    expect(unauthorized).toMatchObject({ ok: false, status: 403 });

    const allowed = await authenticateSantiagoRequest(req, {
      verifyIdToken: vi.fn().mockResolvedValue({ uid: 'u-2', email: 'nurse@hospital.test' }),
      resolveRoleForEmail: vi.fn().mockResolvedValue('nurse_hospital'),
    });
    expect(allowed).toMatchObject({ ok: true, uid: 'u-2', role: 'nurse_hospital' });
  });
});
