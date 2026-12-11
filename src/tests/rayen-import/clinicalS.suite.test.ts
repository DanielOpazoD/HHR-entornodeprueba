import '~/eloisa-extension/clinical-day-runtime.js';
import '~/eloisa-extension/clinical-history-coverage.js';
import '~/eloisa-extension/clinical-read-error-contract.js';
import '~/eloisa-extension/fichamedico-clinical-client.js';
import '~/eloisa-extension/fichamedico-device-evidence-runtime.js';
import '~/eloisa-extension/fichamedico-history-read-model.js';
import {
  createDependencies,
  loadFactory,
  sender,
  sessionIdentity,
} from './clinicalScoreRuntimeExtension.fixture';
import {
  backgroundSource,
  createDependencies as createWriteDependencies,
  cudyrAnswers,
  loadOwner,
} from './clinicalScoreWriteRuntimeExtension.fixture';
import { resolveExtensionPath } from './extensionSourcePath';
import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import type {
  ClinicalFillError,
  ClinicalFillSummary,
} from '@/features/rayen-import/contracts/clinicalFillContracts';
import type { ClinicalReadSource } from '@/features/rayen-import/contracts/clinicalReadSelection';
import {
  mergeClinicalRetrySummary,
  resolveClinicalStageResult,
} from '@/features/rayen-import/domain/clinicalStageResolution';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('clinicalScoreAuthorityExtension', () => {
  describe('Scores tab and clinical identity authority', () => {
    it.each([
      { identityVerified: false, practitionerId: '77', practitionerRoleId: '88' },
      { identityVerified: true, practitionerId: '', practitionerRoleId: '88' },
      { identityVerified: true, practitionerId: '77', practitionerRoleId: 'bad' },
    ])('rejects unverified or incomplete identity before opening a batch: %j', async info => {
      const dependencies = createDependencies({ getFichaFetchInfo: vi.fn(async () => ({ info })) });
      const result = await loadFactory().create(dependencies).handleOptionsRequest({ sender });
      expect(result.error).toContain('verificar una sesión');
      expect(dependencies.fetchFichaClaims).not.toHaveBeenCalled();
      expect(dependencies.chrome.storage.session.set).not.toHaveBeenCalled();
    });

    it.each([
      ['practitionerId', '78'],
      ['practitionerRoleId', '89'],
      ['facId', '1343'],
      ['apiOrigin', 'https://other.example.invalid'],
      ['token', 'renewed-synthetic-token'],
    ])(
      'binds the actual options batch and revalidates %s before form access',
      async (field, value) => {
        const info = {
          apiOrigin: 'https://example.invalid',
          facId: '1342',
          practitionerId: '77',
          practitionerRoleId: '88',
          identityVerified: true,
          role: 'Enfermera',
          token: 'synthetic-token',
        };
        let liveInfo = info;
        const stored: Record<string, unknown> = {};
        const getFichaFetchInfo = vi.fn(async () => ({ info: liveInfo }));
        const dependencies = createDependencies({
          chrome: {
            storage: {
              session: {
                set: vi.fn(async (values: Record<string, unknown>) => {
                  Object.assign(stored, values);
                }),
                get: vi.fn(async () => stored),
              },
            },
          },
          getFichaFetchInfo,
          hasFichaClaim: vi.fn(() => true),
          fetchActiveHospitalizedPatients: vi.fn(async () => ({
            patients: [{ encounterId: '901' }],
          })),
        });
        const runtime = loadFactory().create(dependencies);
        const options = await runtime.handleOptionsRequest({ currentEncId: '901', sender });
        expect(options.ok).toBe(true);
        const batchId = String(options.batchId);
        expect(stored[`hhr-scores-batch-${batchId}`]).toMatchObject({
          senderTabId: 5,
          sessionIdentity: sessionIdentity(info),
        });
        expect(JSON.stringify(stored)).not.toContain('synthetic-token');
        liveInfo = { ...info, [field]: value };
        const result = await runtime.handleFormRequest({
          batchId,
          encId: '901',
          instrument: 'BRADEN',
          sender,
        });
        expect(getFichaFetchInfo).toHaveBeenLastCalledWith(sender);
        if (field === 'token') {
          expect(dependencies.verifyEncounterStillHospitalized).toHaveBeenCalledWith(
            '901',
            liveInfo
          );
        } else {
          expect(result.error).toContain('sesión clínica cambió');
          expect(dependencies.verifyEncounterStillHospitalized).not.toHaveBeenCalled();
        }
      }
    );

    it.each([undefined, { tab: { id: 6 } }])(
      'rejects a different or missing sender before resolving any session',
      async otherSender => {
        const batchId = '12345678-1234-1234-1234-123456789012';
        const getFichaFetchInfo = vi.fn();
        const runtime = loadFactory().create(
          createDependencies({
            getFichaFetchInfo,
            chrome: {
              storage: {
                session: {
                  get: vi.fn(async () => ({
                    [`hhr-scores-batch-${batchId}`]: {
                      createdAt: 1_000_000,
                      senderTabId: 5,
                      patients: [{ encounterId: '901' }],
                    },
                  })),
                  set: vi.fn(),
                },
              },
            },
          })
        );
        expect((await runtime.readScoresBatch(batchId, '901', otherSender)).error).toContain(
          'esta pestaña'
        );
        expect(getFichaFetchInfo).not.toHaveBeenCalled();
      }
    );

    it('fails closed for a pre-upgrade batch with no identity binding', async () => {
      const batchId = '12345678-1234-1234-1234-123456789012';
      const runtime = loadFactory().create(
        createDependencies({
          getFichaFetchInfo: vi.fn(async () => ({ info: {} })),
          chrome: {
            storage: {
              session: {
                get: vi.fn(async () => ({
                  [`hhr-scores-batch-${batchId}`]: {
                    createdAt: 1_000_000,
                    senderTabId: 5,
                    patients: [{ encounterId: '901' }],
                  },
                })),
                set: vi.fn(),
              },
            },
          },
        })
      );
      expect((await runtime.readScoresBatch(batchId, '901', sender)).error).toContain(
        'sesión clínica cambió'
      );
    });

    it('propagates the real save route sender and rejects a changed batch before any POST', async () => {
      const sender = { tab: { id: 5, url: 'https://hhr-entorno-prueba.netlify.app/' } };
      const readScoresBatch = vi.fn(async () => ({ error: 'La sesión clínica cambió.' }));
      const dependencies = createWriteDependencies({ readScoresBatch });
      const runtime = loadOwner().create(dependencies);
      const start = backgroundSource.indexOf(
        '[RUNTIME_MESSAGES.SCORE_SAVE_REQUEST]: runtimeRoute('
      );
      const end = backgroundSource.indexOf('[RUNTIME_MESSAGES.CLINICAL_WRITE_ACK]', start);
      const context = vm.createContext({
        RUNTIME_MESSAGES: { SCORE_SAVE_REQUEST: 'save' },
        runtimeRoute: (handle: unknown) => handle,
        handleScoreSaveRequest: runtime.handleSaveRequest,
      });
      const routes = vm.runInContext('({' + backgroundSource.slice(start, end) + '})', context);
      const request = {
        batchId: 'batch-1',
        encId: '901',
        instrument: 'CUDYR',
        answers: cudyrAnswers,
      };
      expect(await routes.save(request, sender)).toEqual({ error: 'La sesión clínica cambió.' });
      expect(readScoresBatch).toHaveBeenCalledWith('batch-1', '901', sender);
      expect(dependencies.fetchWithTimeout).not.toHaveBeenCalled();
      expect(dependencies.verifyEncounterStillHospitalized).not.toHaveBeenCalled();
    });
  });
});

describe('clinicalSourceErrorCodesExtension', () => {
  type Result = { forms?: unknown[]; error?: string; errorCode?: string };
  const factory = (
    globalThis as typeof globalThis & {
      HhrFichaMedicoClinicalClient: {
        create: (deps: object) => {
          fetchScalesReportWithInfo: (id: string, info?: object) => Promise<Result>;
        };
      };
    }
  ).HhrFichaMedicoClinicalClient;
  const session = {
    token: 'placeholder',
    apiOrigin: 'https://clinical.example',
    practitionerId: '81',
    role: 'Enfermera',
  };
  const read = (fetchWithTimeout: ReturnType<typeof vi.fn>, info: object = session) =>
    factory
      .create({
        resolveFetchInfo: async () => ({ info }),
        fetchWithTimeout,
        defaultTimeoutMs: 45000,
      })
      .fetchScalesReportWithInfo('142040');

  describe('extension forms source codes', () => {
    it.each([
      [401, 'session_required'],
      [403, 'permission_denied'],
      [503, 'source_unavailable'],
    ])(
      'keeps the old error message and adds a bounded code for HTTP %s',
      async (status, errorCode) => {
        const result = await read(vi.fn(async () => ({ ok: false, status })));
        expect(result).toMatchObject({
          error: expect.stringContaining('HTTP ' + status),
          errorCode,
        });
      }
    );
    it('distinguishes missing session, timeout and malformed JSON from valid empty data', async () => {
      expect(await read(vi.fn(), {})).toMatchObject({ errorCode: 'session_required' });
      expect(
        await read(
          vi
            .fn()
            .mockRejectedValue(
              Object.assign(new Error('Texto modificado'), { name: 'TimeoutError' })
            )
        )
      ).toMatchObject({ errorCode: 'source_timeout' });
      expect(
        await read(
          vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ unexpected: true }) }))
        )
      ).toMatchObject({ errorCode: 'invalid_response' });
      expect(await read(vi.fn(async () => ({ ok: true, status: 204 })))).toMatchObject({
        ok: true,
        forms: [],
      });
    });
    it('keeps episode authorization distinct from session failures in the real handler', async () => {
      const source = readFileSync(resolveExtensionPath('background.js'), 'utf8');
      const start = source.indexOf('const handleScalesReportRequest =');
      const end = source.indexOf('\n};', start) + 3;
      const authorized = vi.fn(() => false);
      const handler = vm.runInNewContext(
        source.slice(start, end) + '\nhandleScalesReportRequest;',
        {
          patientFlowRuntime: { canRequestClinicalEpisode: authorized },
          resolveFichaClinicalSession: async () => ({ error: 'Inicia sesión.' }),
          fetchScalesReportWithInfo: vi.fn(),
        }
      );
      expect(await handler({ encId: '142040' })).toMatchObject({
        errorCode: 'episode_not_authorized',
      });
      authorized.mockReturnValue(true);
      expect(await handler({ encId: '142040' })).toMatchObject({ errorCode: 'session_required' });
    });
  });

  it.each([undefined, 'episode_not_authorized', 'future_code'])(
    'the actual page relay preserves legacy errors and additive codes: %s',
    async errorCode => {
      let receive: (event: object) => void = () => {};
      let done: (value: unknown) => void = () => {};
      const reply = new Promise(resolve => {
        done = resolve;
      });
      const page = {
        location: { origin: 'http://localhost:3000' },
        addEventListener: (_: string, listener: typeof receive) => {
          receive = listener;
        },
        removeEventListener: vi.fn(),
        postMessage: done,
      };
      const error = 'Mensaje conservado para HHR anterior';
      vm.runInNewContext(readHhrBridgeSource('content-hhr.js'), {
        window: page,
        console,
        chrome: {
          runtime: {
            id: 'synthetic-runtime',
            getManifest: () => ({ version: '0.48.53' }),
            onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
            sendMessage: async () => ({ error, errorCode }),
          },
        },
        HhrRayenMessageContract: {
          types: { SCALES_REPORT_REQUEST: 'RAYEN_SCALES_REPORT_REQUEST' },
        },
        HhrBridgeGeneration: { createRelay: () => ({ getContext: vi.fn() }) },
      });
      receive({
        source: page,
        origin: page.location.origin,
        data: { type: 'HHR_RAYEN_SCALES_REPORT_REQUEST', reqId: 'request-1', encId: '142040' },
      });
      expect(await reply).toMatchObject({
        type: 'HHR_RAYEN_SCALES_REPORT_RESULT',
        reqId: 'request-1',
        forms: [],
        error,
        errorCode,
      });
    }
  );
});

describe('clinicalSourceRetry', () => {
  const record = () =>
    asStoredDailyRecordShape({
      date: '2026-09-27',
      lastUpdated: '2026-09-28T07:00:00Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Paciente de prueba',
          clinicalEpisodeId: 'episode-1',
          devices: [],
          evaluationScores: { braden: { total: 20 } },
          lastVitalSigns: { heartRate: 72 },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
  const deps = (): ClinicalFillDeps => ({
    fetchDeviceReport: vi.fn().mockResolvedValue({ base64: '', entries: [], source: 'json' }),
    extractDeviceItems: vi.fn().mockResolvedValue([]),
    fetchHistoryScales: vi.fn().mockResolvedValue({ events: [] }),
    fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
    fetchPatientClinicalBundle: vi.fn().mockResolvedValue(null),
    fetchCudyrCategories: vi
      .fn()
      .mockResolvedValue({ items: [], source: 'gestion_camas', historyAvailable: true }),
    applyPatch: vi.fn().mockResolvedValue(undefined),
    registerStaff: vi.fn(async items => items),
    now: () => new Date('2026-09-28T07:00:00Z'),
    createId: () => 'synthetic-id',
  });
  const issue = (source: ClinicalFillError['source'], bedId = 'R2'): ClinicalFillError => ({
    source,
    bedId,
    ...(bedId === '*' ? {} : { clinicalEpisodeId: 'episode-1' }),
    reason: 'source_unavailable',
    message: 'fuente no disponible',
  });
  const retry = (rec: DailyRecord, errors: ClinicalFillError[], completionFailed = false) => {
    const result = resolveClinicalStageResult(
      rec,
      rec,
      undefined,
      { total: 1, patched: 0, errors },
      completionFailed
    );
    if (result.status === 'complete' || !result.retry) throw new Error('Expected pending retry');
    return result.retry;
  };

  describe('manual clinical retry source selection', () => {
    it('recovers a production-shaped global staffing registration failure with history alone', async () => {
      const rec = record();
      const initial = deps();
      vi.mocked(initial.registerStaff!).mockRejectedValue(new Error('registry unavailable'));
      const failed = await runClinicalFill(rec, rec.date, initial);
      expect(failed.errors).toEqual([expect.objectContaining({ bedId: '*', source: 'staffing' })]);
      const token = retry(rec, failed.errors);
      const readers = deps();
      const result = await runClinicalFill(rec, rec.date, {
        ...readers,
        pendingReads: token.pendingReads,
      });
      expect(result.errors).toEqual([]);
      expect(readers.fetchHistoryScales).toHaveBeenCalledTimes(1);
      expect(readers.registerStaff).toHaveBeenCalledTimes(1);
      expect(readers.fetchDeviceReport).not.toHaveBeenCalled();
      expect(readers.fetchScalesForms).not.toHaveBeenCalled();
      expect(readers.fetchCudyrCategories).not.toHaveBeenCalled();
    });

    it('rereads the full confirmed history cohort when recovering run-wide staffing', async () => {
      const rec = record();
      rec.beds.H1C1 = { ...rec.beds.R2, bedId: 'H1C1', clinicalEpisodeId: 'episode-2' };
      const token = retry(rec, [issue('staffing')]);
      expect(token.pendingClinicalEpisodeIds).toEqual(['episode-1', 'episode-2']);
      expect(token.pendingReads).toEqual({ 'episode-1': ['history'], 'episode-2': ['history'] });
      const readers = deps();
      vi.mocked(readers.fetchHistoryScales).mockImplementation(async episode => ({
        events: [],
        nursingActivity: [
          {
            author: episode === 'episode-1' ? 'Ana Prueba' : 'Berta Prueba',
            role: 'Enfermera',
            recordedAt: '2026-09-27T14:00:00-05:00',
            source: 'shift-change',
          },
        ],
      }));
      await runClinicalFill(rec, rec.date, {
        ...readers,
        pendingReads: token.pendingReads,
        allowedClinicalEpisodeIds: token.pendingClinicalEpisodeIds,
      });
      expect(readers.fetchHistoryScales).toHaveBeenCalledTimes(2);
      expect(readers.registerStaff).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ author: 'Ana Prueba' }),
          expect.objectContaining({ author: 'Berta Prueba' }),
        ])
      );
      expect(readers.fetchDeviceReport).not.toHaveBeenCalled();
      expect(readers.fetchScalesForms).not.toHaveBeenCalled();
      expect(readers.fetchCudyrCategories).not.toHaveBeenCalled();
    });

    it('recovers the original confirmed cohort after a narrowed retry develops a persistence failure', () => {
      const rec = record();
      rec.beds.H1C1 = { ...rec.beds.R2, bedId: 'H1C1', clinicalEpisodeId: 'episode-2' };
      rec.beds.H2C1 = { ...rec.beds.R2, bedId: 'H2C1', clinicalEpisodeId: 'unsafe-episode' };
      const result = resolveClinicalStageResult(
        rec,
        rec,
        ['episode-1'],
        { total: 2, patched: 1, errors: [issue('patch')] },
        false,
        ['episode-1', 'episode-2']
      );
      if (result.status === 'complete' || !result.retry) throw new Error('Expected retry');
      expect(result.retry.pendingClinicalEpisodeIds).toEqual(['episode-1', 'episode-2']);
      expect(result.retry.pendingReads).toEqual({ 'episode-2': ['history'] });
    });

    it('recovers a global CUDYR outage without rereading patient sources or resetting staffing', async () => {
      const rec = record();
      const token = retry(rec, [issue('cudyr', '*')]);
      const readers = deps();
      const current = await runClinicalFill(rec, rec.date, {
        ...readers,
        pendingReads: token.pendingReads,
      });
      expect(readers.fetchCudyrCategories).toHaveBeenCalledTimes(1);
      expect(readers.fetchDeviceReport).not.toHaveBeenCalled();
      expect(readers.fetchHistoryScales).not.toHaveBeenCalled();
      expect(readers.fetchScalesForms).not.toHaveBeenCalled();
      expect(readers.fetchPatientClinicalBundle).not.toHaveBeenCalled();
      expect(readers.registerStaff).not.toHaveBeenCalled();
      expect(readers.applyPatch).not.toHaveBeenCalled();
      expect(current.errors).toEqual([]);
      expect(current.staffingProposal).toBeUndefined();
      const previous = await runClinicalFill(rec, rec.date, deps());
      expect(
        mergeClinicalRetrySummary(previous, current, new Set(['R2']), new Set(['episode-1']))
          .staffingProposal
      ).toBe(previous.staffingProposal);
    });

    it('updates only CUDYR while retaining previously stored clinical data', async () => {
      const rec = record();
      const readers = deps();
      const token = retry(rec, [issue('cudyr', '*')]);
      vi.mocked(readers.fetchCudyrCategories).mockResolvedValue({
        items: [{ encId: 'episode-1', crdValue: 'C2', crdDateTime: '2026-09-28T07:00:00Z' }],
        source: 'gestion_camas',
        historyAvailable: true,
      });
      const summary = await runClinicalFill(rec, rec.date, {
        ...readers,
        pendingReads: token.pendingReads,
      });
      expect(summary.errors).toEqual([]);
      const [patch, target] = vi.mocked(readers.applyPatch).mock.calls[0];
      expect(patch['beds.R2.evaluationScores']).toMatchObject({
        braden: { total: 20 },
        cudyr: { category: 'C2' },
      });
      expect(
        Object.keys(patch).every(
          key => key === 'beds.R2.evaluationScores' || key === 'beds.R2.clinicalSyncCheckpoint'
        )
      ).toBe(true);
      expect(target).toMatchObject({ clinicalEpisodeId: 'episode-1', censusDate: rec.date });
    });

    it.each<{ source: ClinicalFillError['source']; expected: ClinicalReadSource[] }>([
      { source: 'devices', expected: ['devices'] },
      { source: 'vitals', expected: ['history', 'forms'] },
      { source: 'scales', expected: ['history', 'forms'] },
      { source: 'staffing', expected: ['history'] },
    ])('retries only the readers required by $source', async ({ source, expected }) => {
      const rec = record();
      const readers = deps();
      const token = retry(rec, [issue(source)]);
      await runClinicalFill(rec, rec.date, { ...readers, pendingReads: token.pendingReads });
      for (const [name, read] of [
        ['devices', readers.fetchDeviceReport],
        ['history', readers.fetchHistoryScales],
        ['forms', readers.fetchScalesForms],
        ['cudyr', readers.fetchCudyrCategories],
      ] as const) {
        expect(read).toHaveBeenCalledTimes(expected.includes(name) ? 1 : 0);
      }
      expect(readers.fetchPatientClinicalBundle).not.toHaveBeenCalled();
    });

    it('unions global and episode-specific failures and follows the episode after a bed move', async () => {
      const rec = record();
      const token = retry(rec, [issue('cudyr', '*'), issue('vitals')]);
      rec.beds.H1C1 = { ...rec.beds.R2, bedId: 'H1C1' };
      delete rec.beds.R2;
      const readers = deps();
      await runClinicalFill(rec, rec.date, { ...readers, pendingReads: token.pendingReads });
      expect(readers.fetchScalesForms).toHaveBeenCalledWith('episode-1');
      expect(readers.fetchHistoryScales).toHaveBeenCalledWith('episode-1', rec.date, {
        lookbackDays: 14,
      });
      expect(readers.fetchCudyrCategories).toHaveBeenCalledTimes(1);
      expect(readers.fetchDeviceReport).not.toHaveBeenCalled();
    });

    it('does not use another episode selection for a new occupant of the same bed', async () => {
      const rec = record();
      const token = retry(rec, [issue('cudyr', '*')]);
      rec.beds.R2.clinicalEpisodeId = 'episode-2';
      const readers = deps();
      const result = await runClinicalFill(rec, rec.date, {
        ...readers,
        pendingReads: token.pendingReads,
        allowedClinicalEpisodeIds: token.pendingClinicalEpisodeIds,
      });
      expect(result.total).toBe(0);
      expect(result.staffingProposal).toBeUndefined();
      expect(readers.fetchCudyrCategories).not.toHaveBeenCalled();
      expect(readers.applyPatch).not.toHaveBeenCalled();
    });

    it.each(['patch', 'census'] as const)(
      'falls back to complete evidence after a %s failure',
      async source => {
        const rec = record();
        const readers = deps();
        const token = retry(rec, [issue(source)]);
        await runClinicalFill(rec, rec.date, { ...readers, pendingReads: token.pendingReads });
        expect(readers.fetchDeviceReport).toHaveBeenCalledTimes(1);
        expect(readers.fetchHistoryScales).toHaveBeenCalledTimes(1);
        expect(readers.fetchScalesForms).toHaveBeenCalledTimes(1);
        expect(readers.fetchCudyrCategories).toHaveBeenCalledTimes(1);
      }
    );

    it('falls back to complete evidence when audit completion failed', () => {
      expect(retry(record(), [issue('cudyr', '*')], true).pendingReads).toBeUndefined();
    });

    it('retains a CUDYR-only retry after another outage instead of inventing missing sources', async () => {
      const rec = record();
      const readers = deps();
      const token = retry(rec, [issue('cudyr', '*')]);
      vi.mocked(readers.fetchCudyrCategories).mockRejectedValue(new Error('timeout'));
      const summary: ClinicalFillSummary = await runClinicalFill(rec, rec.date, {
        ...readers,
        pendingReads: token.pendingReads,
      });
      expect(summary.errors).toHaveLength(1);
      expect(retry(rec, summary.errors).pendingReads).toEqual({ 'episode-1': ['cudyr'] });
    });
  });
});
