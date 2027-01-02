import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Functions } from 'firebase/functions';
import { defaultFunctionsRuntime } from '@/services/firebase-runtime/functionsRuntime';
import {
  SANTIAGO_FUNCTIONS_REGION,
  invokeSantiagoCallable,
} from '@/services/firebase-runtime/santiagoCallableRouter';
import { callCudyrFunction } from '@/services/cudyr/cudyrFunctionsCall';
import { loadCudyrReport } from '@/features/cudyr/services/cudyrReportLoader';
import { cudyrReportCache } from '@/features/cudyr/services/cudyrReportCache';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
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
import { clinicalChecklist } from '@/features/clinical-library/services/checklistService';
import {
  previewDailyRecordRestore,
  restoreDailyRecord,
} from '@/features/admin/services/dailyRecordRestoreService';
import { roleService } from '@/features/admin/services/roleService';
import { openOrCreateMedicalHandoffSpreadsheet } from '@/features/handoff/components/MedicalHandoffSpreadsheetAction';
import {
  confirmScannedDocumentUploaded,
  listScannedDocuments,
  submitScannedDocument,
} from '@/features/document-scanner/services/documentScannerQueueService';
import { listPatientOptionsWithPrescriptionPin } from '@/features/document-scanner/services/qrDocumentAccessService';
import { callAccount } from '@/services/auth/nursingAccountService';
import { DataFactory } from '@/tests/factories/DataFactory';

const mocks = vi.hoisted(() => ({
  getRegionalFunctions: vi.fn(),
  getFunctions: vi.fn(),
  httpsCallable: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('firebase/functions', () => ({
  httpsCallable: mocks.httpsCallable,
}));

describe('santiagoCallableRouter', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    mocks.getRegionalFunctions.mockImplementation(async (region: string) => ({ region }));
    mocks.getFunctions.mockResolvedValue({ region: 'us-central1' });
    vi.spyOn(defaultFunctionsRuntime, 'getRegionalFunctions').mockImplementation(
      region => mocks.getRegionalFunctions(region) as Promise<Functions>
    );
    vi.spyOn(defaultFunctionsRuntime, 'getFunctions').mockImplementation(
      () => mocks.getFunctions() as Promise<Functions>
    );
    mocks.httpsCallable.mockReturnValue(mocks.invoke);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('invokeSantiagoCallable routes directly to southamerica-west1 with optional timeout', async () => {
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
    expect(mocks.getFunctions).not.toHaveBeenCalled();
  });

  it('aborts when authoring session guard fails before or after the Santiago call', async () => {
    let sessionAlive = true;
    mocks.invoke.mockImplementationOnce(async () => {
      sessionAlive = false;
      return { data: { ok: true } };
    });

    await expect(
      invokeSantiagoCallable(
        { ok: true },
        {
          name: 'archiveCudyrHistorySantiago',
          checkSession: () => {
            if (!sessionAlive) throw new Error('La sesión cambió.');
          },
        }
      )
    ).rejects.toThrow('La sesión cambió.');

    expect(mocks.httpsCallable).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('falls back to runtime.getFunctions only when a test runtime omits getRegionalFunctions', async () => {
    mocks.invoke.mockResolvedValueOnce({ data: { ok: true } });
    const result = await invokeSantiagoCallable(undefined, {
      name: 'listNursingAccountsSantiago',
      runtime: { getFunctions: mocks.getFunctions },
    });
    expect(result).toEqual({ ok: true });
    expect(mocks.getFunctions).toHaveBeenCalledOnce();
    expect(mocks.invoke).toHaveBeenCalledWith();
  });

  it('routes all Wave 1 clinical callables directly to southamerica-west1', async () => {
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
    // The initial warm-up and the save use Santiago. An immediate repeat adds no third call.
    await warmRayenClinicalEnrichmentBatch();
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

  it('routes all Wave 2/3/4 frontend callable services directly to Santiago without Gen 1 fallback', async () => {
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
      .mockResolvedValueOnce({ data: { id: 'scan-1', createdAt: '2026-12-02T10:00:00.000Z' } })
      .mockResolvedValueOnce({ data: { documents: [] } })
      .mockResolvedValueOnce({ data: { ok: true, purged: true } })
      .mockResolvedValueOnce({ data: { date: '2026-12-02', patientOptions: [] } })
      .mockResolvedValue({ data: { ok: true } });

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
    await callAccount('signInWithRut', { rut: '111111111' });
    await callAccount('listNursingAccounts');

    const calledEndpoints = mocks.httpsCallable.mock.calls.map(
      ([runtime, name]) => `${(runtime as { region: string }).region}:${String(name)}`
    );

    expect(calledEndpoints).toEqual([
      'southamerica-west1:clinicalChecklistsSantiago',
      'southamerica-west1:previewDailyRecordRestoreSantiago',
      'southamerica-west1:restoreDailyRecordSantiago',
      'southamerica-west1:setUserRoleSantiago',
      'southamerica-west1:openMedicalHandoffSpreadsheetSantiago',
      'southamerica-west1:submitScannedDocumentSantiago',
      'southamerica-west1:listScannedDocumentsSantiago',
      'southamerica-west1:confirmScannedDocumentUploadedSantiago',
      'southamerica-west1:listPrescriptionUploadPatientOptionsSantiago',
      'southamerica-west1:signInWithRutSantiago',
      'southamerica-west1:listNursingAccountsSantiago',
    ]);

    // Direct Gen 2 callers propagate errors without falling back to retired Gen 1 twins.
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

    mocks.httpsCallable.mockClear();
    mocks.invoke.mockRejectedValueOnce({ code: 'functions/unavailable', message: 'Transient' });
    await expect(
      roleService.forceSyncUser('clinico@example.test', 'nurse_hospital')
    ).rejects.toMatchObject({
      code: 'functions/unavailable',
    });
    expect(
      mocks.httpsCallable.mock.calls.map(
        ([runtime, name]) => `${(runtime as { region: string }).region}:${String(name)}`
      )
    ).toEqual(['southamerica-west1:setUserRoleSantiago']);
    expect(mocks.getFunctions).not.toHaveBeenCalled();
  });

  it('refreshes the ID token once and retries on transient functions/unauthenticated', async () => {
    const getIdToken = vi.fn().mockResolvedValue('fresh-token');
    mocks.invoke
      .mockRejectedValueOnce({ code: 'functions/unauthenticated', message: 'Token expired' })
      .mockResolvedValueOnce({ data: { recovered: true } });

    const result = await invokeSantiagoCallable(
      { ok: true },
      {
        name: 'patchDailyRecordWithClinicalAuthoritySantiago',
        authRuntime: { getCurrentUser: () => ({ getIdToken }) as never },
      }
    );

    expect(result).toEqual({ recovered: true });
    expect(getIdToken).toHaveBeenCalledTimes(1);
    expect(getIdToken).toHaveBeenCalledWith(true);
    expect(mocks.invoke).toHaveBeenCalledTimes(2);
  });

  it('reclassifies token refresh network failure as transient unavailable instead of permanent unauthenticated', async () => {
    const getIdToken = vi.fn().mockRejectedValue({ code: 'auth/network-request-failed' });
    mocks.invoke.mockRejectedValueOnce({ code: 'functions/unauthenticated', message: 'Offline' });

    await expect(
      invokeSantiagoCallable(
        { ok: true },
        {
          name: 'patchDailyRecordWithClinicalAuthoritySantiago',
          authRuntime: { getCurrentUser: () => ({ getIdToken }) as never },
        }
      )
    ).rejects.toMatchObject({ code: 'unavailable' });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });

  it('propagates readIncomplete over real invokeSantiagoCallable BEFORE unmount AbortError throws', async () => {
    admitSyntheticSession('owner-r1801', 'gen-r1801');
    try {
      const cache = cudyrReportCache(loadCudyrReport, 'owner-r1801:gen-r1801', true);
      cache.clear();
      cache.put({
        schemaVersion: 1,
        policyVersion: 3,
        monthRevision: 3,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-05T17:00:00Z',
        rows: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        coverage: [],
        issues: [],
      });
      expect(cache.getFullMonth('2026-09')).toBeDefined();
      let resolveInvoke!: (value: unknown) => void;
      mocks.invoke.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveInvoke = resolve;
          })
      );
      const controller = new AbortController();
      const pending = loadCudyrReport('2026-09-01', '2026-09-30', controller.signal);
      await vi.waitFor(() => expect(resolveInvoke).toBeTypeOf('function'));
      // Unmount aborts the signal while the real callable is on the wire.
      controller.abort();
      resolveInvoke({
        data: {
          policyVersion: 3,
          state: 'ready',
          month: '2026-09',
          revision: 4,
          generatedAt: '2026-10-05T18:00:00Z',
          days: {},
          changedDays: [],
          removedDates: [],
          monthIssues: ['Evidencia incompleta'],
          readIncomplete: true,
        },
      });
      await expect(pending).rejects.toThrow();
      expect(cache.getFullMonth('2026-09')).toBeUndefined();
    } finally {
      clearSyntheticSession();
    }
  });
});
