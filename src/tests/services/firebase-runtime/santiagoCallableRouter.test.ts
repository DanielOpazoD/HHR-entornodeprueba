// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SANTIAGO_FUNCTIONS_REGION,
  invokeSantiagoCallable,
  invokeSantiagoPreferredCallable,
  isRecoverableSantiagoEndpointError,
  resetSantiagoCallableCooldownsForTest,
  shouldPreferSantiagoFunctions,
} from '@/services/firebase-runtime/santiagoCallableRouter';
import { callCudyrFunction } from '@/services/cudyr/cudyrFunctionsCall';
import {
  callRayenClinicalEnrichmentBatch,
  warmRayenClinicalEnrichmentBatch,
  type RayenClinicalEnrichmentBatchPayload,
} from '@/features/rayen-import/bridge/rayenClinicalEnrichmentBatchClient';
import {
  patchDailyRecordWithClinicalAuthorityCallable,
  saveDailyRecordWithClinicalAuthorityCallable,
} from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import { saveAnalyticsSpecialtyReclassification } from '@/features/analytics/services/analyticsSpecialtyReclassificationService';
import { fetchRemoteMinsalStatsSnapshot } from '@/features/analytics/controllers/minsalStatsQueryController';
import {
  publishSpecialtyMemory,
  requestSpecialtySuggestion,
  saveSpecialtyRules,
} from '@/features/census/services/specialtyJevClient';
import { clinicalChecklist } from '@/services/clinical-checklists/checklistService';
import {
  previewDailyRecordRestore,
  restoreDailyRecord,
} from '@/features/admin/services/dailyRecordRestoreService';
import { roleService } from '@/features/admin/services/roleService';
import { openOrCreateMedicalHandoffSpreadsheet } from '@/features/handoff/services/medicalHandoffSpreadsheetService';
import {
  listPrescriptionUploadPatientOptions,
  listPrescriptionUploadReadonlyRecords,
  setPrescriptionAccessPin,
  submitPrescriptionPhoto,
  validatePrescriptionAccessPin,
} from '@/features/prescriptions/services/prescriptionAccessService';
import {
  confirmScannedDocumentUploaded,
  listScannedDocuments,
  submitScannedDocument,
} from '@/features/document-scanner/services/documentScannerQueueService';
import { listPatientOptionsWithPrescriptionPin } from '@/features/document-scanner/services/qrDocumentAccessService';
import { DataFactory } from '@/tests/factories/DataFactory';

const mocks = vi.hoisted(() => ({
  getRegionalFunctions: vi.fn(),
  getFunctions: vi.fn(),
  httpsCallable: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@/services/firebase-runtime/functionsRuntime', () => ({
  defaultFunctionsRuntime: {
    getRegionalFunctions: mocks.getRegionalFunctions,
    getFunctions: mocks.getFunctions,
  },
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: mocks.httpsCallable,
}));

describe('santiagoCallableRouter', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    resetSantiagoCallableCooldownsForTest();
    mocks.getRegionalFunctions.mockImplementation(async (region: string) => ({ region }));
    mocks.getFunctions.mockResolvedValue({ region: 'us-central1' });
    mocks.httpsCallable.mockReturnValue(mocks.invoke);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    resetSantiagoCallableCooldownsForTest();
  });

  it('prefers Santiago by default for hhr-pruebas and honors explicit overrides', () => {
    expect(shouldPreferSantiagoFunctions()).toBe(false);

    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    expect(shouldPreferSantiagoFunctions()).toBe(true);

    vi.stubEnv('VITE_CLINICAL_FUNCTIONS_REGION', 'legacy');
    expect(shouldPreferSantiagoFunctions()).toBe(false);

    vi.stubEnv('VITE_CLINICAL_FUNCTIONS_REGION', 'southamerica-east1');
    expect(shouldPreferSantiagoFunctions()).toBe(false);

    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'demo-hhr');
    vi.stubEnv('VITE_CLINICAL_FUNCTIONS_REGION', 'southamerica-west1');
    expect(shouldPreferSantiagoFunctions()).toBe(true);
  });

  it('routes to Santiago using runtime FirebaseApp projectId when build-time VITE_FIREBASE_PROJECT_ID is unset', async () => {
    expect(shouldPreferSantiagoFunctions('hhr-pruebas')).toBe(true);
    expect(shouldPreferSantiagoFunctions('other-project')).toBe(false);

    mocks.invoke.mockResolvedValueOnce({ data: { ok: true } });
    await invokeSantiagoPreferredCallable(
      { ok: true },
      {
        santiagoName: 'clinicalChecklistsSantiago',
        fallbackName: 'clinicalChecklists',
        fallbackRegion: 'southamerica-east1',
        runtime: {
          getFunctions: mocks.getFunctions,
          getRegionalFunctions: mocks.getRegionalFunctions,
          getProjectId: () => 'hhr-pruebas',
        },
      }
    );

    expect(mocks.getRegionalFunctions).toHaveBeenCalledWith(SANTIAGO_FUNCTIONS_REGION);
    expect(mocks.httpsCallable).toHaveBeenCalledWith(
      { region: SANTIAGO_FUNCTIONS_REGION },
      'clinicalChecklistsSantiago'
    );
  });

  it('classifies only transport/availability failures as recoverable for Santiago fallback', () => {
    expect(isRecoverableSantiagoEndpointError({ code: 'functions/unavailable' })).toBe(true);
    expect(isRecoverableSantiagoEndpointError({ code: 'unavailable' })).toBe(true);
    expect(isRecoverableSantiagoEndpointError({ code: 'functions/internal' })).toBe(true);
    expect(isRecoverableSantiagoEndpointError(new TypeError('Failed to fetch'))).toBe(true);

    // Structured handler details prove the Santiago callable itself executed.
    expect(
      isRecoverableSantiagoEndpointError({
        code: 'functions/internal',
        details: { serverTimingsMs: { handlerMs: 12 } },
      })
    ).toBe(false);

    for (const code of [
      'functions/permission-denied',
      'functions/unauthenticated',
      'functions/invalid-argument',
      'functions/failed-precondition',
      'functions/aborted',
      'functions/already-exists',
      'functions/not-found',
      'functions/deadline-exceeded',
      'functions/resource-exhausted',
      'functions/cancelled',
    ]) {
      expect(isRecoverableSantiagoEndpointError({ code }), code).toBe(false);
    }
    expect(isRecoverableSantiagoEndpointError(new Error('La sesión cambió.'))).toBe(false);
  });

  it('falls back to Gen 1 on recoverable Santiago fault and cools down only that endpoint', async () => {
    vi.useFakeTimers();
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    mocks.invoke
      .mockRejectedValueOnce({ code: 'functions/unavailable', message: 'Regional outage' })
      .mockResolvedValueOnce({ data: { from: 'legacy' } })
      .mockResolvedValueOnce({ data: { from: 'legacy-cooldown' } })
      .mockResolvedValueOnce({ data: { from: 'other-santiago' } });

    const first = await invokeSantiagoPreferredCallable(
      { ok: true },
      {
        santiagoName: 'archiveCudyrHistorySantiago',
        fallbackName: 'archiveCudyrHistory',
        fallbackRegion: 'southamerica-east1',
        timeoutMs: 20_000,
      }
    );
    expect(first).toEqual({ from: 'legacy' });
    expect(mocks.getRegionalFunctions).toHaveBeenNthCalledWith(1, SANTIAGO_FUNCTIONS_REGION);
    expect(mocks.getRegionalFunctions).toHaveBeenNthCalledWith(2, 'southamerica-east1');
    expect(mocks.httpsCallable).toHaveBeenNthCalledWith(
      1,
      { region: SANTIAGO_FUNCTIONS_REGION },
      'archiveCudyrHistorySantiago',
      { timeout: 20_000 }
    );
    expect(mocks.httpsCallable).toHaveBeenNthCalledWith(
      2,
      { region: 'southamerica-east1' },
      'archiveCudyrHistory',
      { timeout: 20_000 }
    );

    // Within cooldown window, the same endpoint skips Santiago directly.
    const second = await invokeSantiagoPreferredCallable(
      { ok: true },
      {
        santiagoName: 'archiveCudyrHistorySantiago',
        fallbackName: 'archiveCudyrHistory',
        fallbackRegion: 'southamerica-east1',
      }
    );
    expect(second).toEqual({ from: 'legacy-cooldown' });
    expect(mocks.httpsCallable).toHaveBeenNthCalledWith(
      3,
      { region: 'southamerica-east1' },
      'archiveCudyrHistory'
    );

    // A different endpoint still uses Santiago unaffected by the first cooldown.
    const other = await invokeSantiagoPreferredCallable(
      { ok: true },
      {
        santiagoName: 'readCudyrHistorySantiago',
        fallbackName: 'readCudyrHistory',
        fallbackRegion: 'southamerica-east1',
      }
    );
    expect(other).toEqual({ from: 'other-santiago' });
    expect(mocks.httpsCallable).toHaveBeenNthCalledWith(
      4,
      { region: SANTIAGO_FUNCTIONS_REGION },
      'readCudyrHistorySantiago'
    );
  });

  it('aborts without falling back when authoring session changes during Santiago call', async () => {
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    let sessionAlive = true;
    mocks.invoke.mockImplementationOnce(async () => {
      sessionAlive = false;
      throw { code: 'functions/unavailable' };
    });

    await expect(
      invokeSantiagoPreferredCallable(
        { ok: true },
        {
          santiagoName: 'archiveCudyrHistorySantiago',
          fallbackName: 'archiveCudyrHistory',
          fallbackRegion: 'southamerica-east1',
          checkSession: () => {
            if (!sessionAlive) throw new Error('La sesión cambió.');
          },
        }
      )
    ).rejects.toThrow('La sesión cambió.');

    expect(mocks.httpsCallable).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('routes all 11 Phase-B clinical callables to southamerica-west1 in hhr-pruebas', async () => {
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    const guard = { check: vi.fn() } as unknown as Parameters<typeof callCudyrFunction>[2];
    mocks.invoke.mockResolvedValue({
      data: {
        success: true,
        revision: 3,
        aiMode: 'consultative',
        rules: [],
        memory: [],
        status: 'complete',
        result: {
          model: 'gemini',
          promptVersion: 'v1',
          choice: 'Medicina Interna',
          specialty: 'Medicina Interna',
          confidence: 0.9,
        },
      },
    });

    await saveDailyRecordWithClinicalAuthorityCallable({
      date: '2026-12-02',
      record: DataFactory.createMockDailyRecord('2026-12-02'),
      mode: 'enforced',
    });
    await patchDailyRecordWithClinicalAuthorityCallable({
      date: '2026-12-02',
      patch: { 'beds.R1.pathology': 'Neumonía' },
      mode: 'enforced',
    });

    const batchPayload: RayenClinicalEnrichmentBatchPayload = {
      date: '2026-12-02',
      authorityDate: '2026-12-02',
      runId: 'run-1',
      mutationId: 'mut-1',
      expectedLastUpdated: '2026-12-02T10:00:00.000Z',
      baseRevision: 1,
      fieldContractVersion: 2,
      mode: 'enforced',
      patches: [],
    };
    await callRayenClinicalEnrichmentBatch(batchPayload);
    await warmRayenClinicalEnrichmentBatch();

    await callCudyrFunction('archiveCudyrHistory', { ok: true }, guard);
    await callCudyrFunction('readCudyrHistory', { ok: true }, guard);
    await callCudyrFunction('setAdminCudyrResult', { ok: true }, guard);

    await fetchRemoteMinsalStatsSnapshot({
      queryClient: {
        getQueryState: () => undefined,
        isMutating: () => 0,
      } as never,
      reclassificationsQueryKey: ['reclass'],
      saveReclassificationMutationKey: ['save-reclass'],
      hospitalId: 'hanga_roa',
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      safeRemoteOptions: {},
    });

    await saveAnalyticsSpecialtyReclassification({
      hospitalId: 'hanga_roa',
      date: '2026-12-02',
      movementKind: 'discharge',
      movementId: 'm-1',
      reportingSpecialty: 'Cirugía',
    });

    await saveSpecialtyRules(
      {
        revision: 3,
        autoEnabled: true,
        memoryEnabled: true,
        aiMode: 'consultative',
        rules: [],
        memory: [],
      },
      [],
      true
    );
    await requestSpecialtySuggestion(
      { date: '2026-12-02', bedId: 'R1', target: 'bed', episodeId: 'ep-1' },
      'req-1',
      { code: 'J18.9', canonicalLabel: 'Neumonía' }
    );
    await publishSpecialtyMemory(
      { date: '2026-12-02', bedId: 'R1', target: 'bed', episodeId: 'ep-1' },
      'Medicina Interna',
      'J18.9',
      'dec-1'
    );

    const calledEndpoints = mocks.httpsCallable.mock.calls.map(
      ([runtime, name]) => `${(runtime as { region: string }).region}:${String(name)}`
    );

    expect(calledEndpoints).toEqual([
      'southamerica-west1:saveDailyRecordWithClinicalAuthoritySantiago',
      'southamerica-west1:patchDailyRecordWithClinicalAuthoritySantiago',
      'southamerica-west1:applyRayenClinicalEnrichmentBatchSantiago',
      'southamerica-west1:applyRayenClinicalEnrichmentBatchSantiago',
      'southamerica-west1:archiveCudyrHistorySantiago',
      'southamerica-west1:readCudyrHistorySantiago',
      'southamerica-west1:setAdminCudyrResultSantiago',
      'southamerica-west1:calculateMinsalStatsSantiago',
      'southamerica-west1:setMinsalSpecialtyReclassificationSantiago',
      'southamerica-west1:configureSpecialtyPolicySantiago',
      'southamerica-west1:requestSpecialtyJevSuggestionSantiago',
      'southamerica-west1:requestSpecialtyJevSuggestionSantiago',
      'southamerica-west1:publishSpecialtyMemorySantiago',
    ]);
    expect(mocks.getFunctions).not.toHaveBeenCalled();
  });

  it('routes all Wave 2/3 frontend callable services to Santiago in hhr-pruebas and falls back on unavailable', async () => {
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    const restoreSummary = {
      lastUpdated: '2026-12-02T10:00:00.000Z',
      revision: 3,
      occupiedBeds: [],
      clinicalCribs: [],
      discharges: [],
      transfers: [],
      cma: [],
      warnings: [],
      episodeDocuments: [],
    };
    mocks.invoke
      .mockResolvedValueOnce({ data: { templates: [], manage: false, uid: 'u1', authorName: 'A' } })
      .mockResolvedValueOnce({
        data: { date: '2026-12-02', current: restoreSummary, selected: restoreSummary },
      })
      .mockResolvedValueOnce({
        data: {
          success: true,
          date: '2026-12-02',
          lastUpdated: '2026-12-02T10:01:00.000Z',
          revision: 4,
          backupId: 'b1',
          backupExpiresAt: '2026-12-09T10:01:00.000Z',
        },
      })
      .mockResolvedValueOnce({ data: { success: true, message: 'ok' } })
      .mockResolvedValueOnce({
        data: {
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/abc123/edit',
          created: false,
          rowCount: 1,
          date: '2026-12-02',
          storageStatus: 'configured',
        },
      })
      .mockResolvedValueOnce({ data: { valid: true } })
      .mockResolvedValueOnce({ data: { date: '2026-12-02', patientOptions: [] } })
      .mockResolvedValueOnce({ data: { date: '2026-12-02', records: [] } })
      .mockResolvedValueOnce({ data: { id: 'rx-1', expiresAt: '2026-12-09T00:00:00.000Z' } })
      .mockResolvedValueOnce({ data: { ok: true } })
      .mockResolvedValueOnce({ data: { id: 'scan-1', createdAt: '2026-12-02T10:00:00.000Z' } })
      .mockResolvedValueOnce({ data: { documents: [] } })
      .mockResolvedValueOnce({ data: { ok: true, purged: true } })
      .mockResolvedValueOnce({ data: { date: '2026-12-02', patientOptions: [] } });

    await clinicalChecklist({ action: 'templates' });
    await previewDailyRecordRestore({ date: '2026-12-02', backupId: 'b0' });
    await restoreDailyRecord({
      date: '2026-12-02',
      backupId: 'b0',
      expectedLastUpdated: '2026-12-02T10:00:00.000Z',
      confirmationDate: '2026-12-02',
    });
    await roleService.forceSyncUser('clinico@example.test', 'nurse_hospital');
    await openOrCreateMedicalHandoffSpreadsheet({ date: '2026-12-02', rows: [] });
    await validatePrescriptionAccessPin({ pin: '1234' });
    await listPrescriptionUploadPatientOptions({ pin: '1234' });
    await listPrescriptionUploadReadonlyRecords({ pin: '1234', date: '2026-12-02' });
    await submitPrescriptionPhoto({
      pin: '1234',
      prescriptionType: 'comun',
      fullImageBase64: 'AA==',
      thumbnailBase64: 'AA==',
      fullImageWidth: 100,
      fullImageHeight: 100,
    });
    await setPrescriptionAccessPin({ newPin: '5678' });
    await submitScannedDocument({
      pin: '1234',
      submissionKey: 'k-1',
      requestDate: '2026-12-02',
      sourceDate: '2026-12-02',
      patientOptionKey: 'opt-1',
      expectedPatientRut: '11.111.111-1',
      pageCount: 1,
      pageImagesBase64: ['AA=='],
    });
    await listScannedDocuments();
    await confirmScannedDocumentUploaded('scan-1');
    await listPatientOptionsWithPrescriptionPin('1234');

    const calledEndpoints = mocks.httpsCallable.mock.calls.map(
      ([runtime, name]) => `${(runtime as { region: string }).region}:${String(name)}`
    );

    expect(calledEndpoints).toEqual([
      'southamerica-west1:clinicalChecklistsSantiago',
      'southamerica-west1:previewDailyRecordRestoreSantiago',
      'southamerica-west1:restoreDailyRecordSantiago',
      'southamerica-west1:setUserRoleSantiago',
      'southamerica-west1:openMedicalHandoffSpreadsheetSantiago',
      'southamerica-west1:validatePrescriptionAccessPinSantiago',
      'southamerica-west1:listPrescriptionUploadPatientOptionsSantiago',
      'southamerica-west1:listPrescriptionUploadReadonlyRecordsSantiago',
      'southamerica-west1:submitPrescriptionPhotoSantiago',
      'southamerica-west1:setPrescriptionAccessPinSantiago',
      'southamerica-west1:submitScannedDocumentSantiago',
      'southamerica-west1:listScannedDocumentsSantiago',
      'southamerica-west1:confirmScannedDocumentUploadedSantiago',
      'southamerica-west1:listPrescriptionUploadPatientOptionsSantiago',
    ]);

    // Direct Gen 2 Block 1 callers invoke Santiago without falling back to retired Gen 1 twins.
    mocks.httpsCallable.mockClear();
    mocks.invoke.mockRejectedValueOnce({ code: 'functions/unavailable', message: 'Transient' });
    await expect(clinicalChecklist({ action: 'templates' })).rejects.toMatchObject({
      code: 'functions/unavailable',
    });
    expect(
      mocks.httpsCallable.mock.calls.map(
        ([runtime, name]) => `${(runtime as { region: string }).region}:${String(name)}`
      )
    ).toEqual(['southamerica-west1:clinicalChecklistsSantiago']);

    // Verify fail-safe Gen 1 fallback still works for Block 2 Strangler endpoints (setUserRole).
    mocks.httpsCallable.mockClear();
    mocks.invoke
      .mockRejectedValueOnce({ code: 'functions/internal', message: 'CORS/403 before invoker' })
      .mockResolvedValueOnce({
        data: { success: true, message: 'ok' },
      });
    await roleService.forceSyncUser('clinico@example.test', 'nurse_hospital');
    expect(
      mocks.httpsCallable.mock.calls.map(
        ([runtime, name]) => `${(runtime as { region: string }).region}:${String(name)}`
      )
    ).toEqual(['southamerica-west1:setUserRoleSantiago', 'us-central1:setUserRole']);
  });

  it('invokeSantiagoCallable always routes directly to southamerica-west1 without projectId gate', async () => {
    mocks.invoke.mockResolvedValueOnce({ data: { ok: true } });
    const result = await invokeSantiagoCallable(
      { ok: true },
      { name: 'clinicalChecklistsSantiago', timeoutMs: 15_000 }
    );
    expect(result).toEqual({ ok: true });
    expect(mocks.getRegionalFunctions).toHaveBeenCalledWith(SANTIAGO_FUNCTIONS_REGION);
    expect(mocks.httpsCallable).toHaveBeenCalledWith(
      { region: SANTIAGO_FUNCTIONS_REGION },
      'clinicalChecklistsSantiago',
      { timeout: 15_000 }
    );
  });
});
