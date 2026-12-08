import { resolveExtensionPath } from './extensionSourcePath';
import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import { readHhrBridgeSource } from './support/hhrOriginPolicyFixture';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { HistoricalCudyrBatchItem } from '@/features/rayen-import/contracts/clinicalFillContracts';
import { selectEligibleEgresoRows } from '@/features/rayen-import/domain/egresoReportEligibility';
import { dropRedundantUnverifiedReportConflicts } from '@/features/rayen-import/domain/redundantReportRowConflicts';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { ArchiveCudyrHistoryRequest } from '@/types/domain/cudyrHistory';
import type { CudyrSourcePlacement } from '@/types/domain/cudyrPlacement';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('contentHhrSyncBundleCancel', () => {
  /**
   * HHR ↔ extensión: cancelar una captura en curso.
   *
   * Antes, cancelar en HHR sólo borraba el id local: la extensión seguía capturando ambas fuentes
   * hasta 75 s y la respuesta tardía volvía como error. Ahora HHR publica la cancelación, el relay
   * la reenvía al service worker y silencia cualquier respuesta marcada como cancelada.
   */

  const relaySource = readHhrBridgeSource('content-hhr-sync-bundle.js');
  const ORIGIN = 'http://localhost:3001';

  type PageMessage = { source: unknown; origin: string; data: Record<string, unknown> };

  // Await the actual relay promise chain, including its final catch handler.
  // Negative assertions must run after completion, not after an arbitrary timer.
  const trackResponses = () => {
    const pending: Promise<unknown>[] = [];
    type ResponseChain = {
      then: (fulfilled: (value: unknown) => unknown) => ResponseChain;
      catch: (rejected: (reason: unknown) => unknown) => ResponseChain;
    };
    const track = (promise: Promise<unknown>): ResponseChain => {
      pending.push(promise);
      return {
        then: fulfilled => track(promise.then(fulfilled)),
        catch: rejected => track(promise.catch(rejected)),
      };
    };
    const settle = async () => {
      let completed = 0;
      while (completed < pending.length) {
        const current = pending.slice(completed);
        completed = pending.length;
        await Promise.allSettled(current);
      }
    };
    return { track, settle };
  };

  const createHarness = (respond: (message: Record<string, unknown>) => Promise<unknown>) => {
    const listeners: Array<(event: PageMessage) => void> = [];
    const postMessage = vi.fn();
    const responses = trackResponses();
    const sendMessage = vi.fn((message: Record<string, unknown>) =>
      responses.track(respond(message))
    );
    const windowObject = {
      location: { origin: ORIGIN },
      removeEventListener: () => undefined,
      addEventListener: vi.fn((type: string, listener: (event: PageMessage) => void) => {
        if (type === 'message') listeners.push(listener);
      }),
      postMessage,
    };
    const context = vm.createContext({
      window: windowObject,
      chrome: { runtime: { id: 'current-extension', sendMessage } },
      console,
      HhrRayenMessageContract: {
        types: {
          SYNC_BUNDLE_REQUEST: 'RAYEN_SYNC_BUNDLE_REQUEST',
          SYNC_BUNDLE_CANCEL: 'RAYEN_SYNC_BUNDLE_CANCEL',
        },
      },
    });
    vm.runInContext(relaySource, context, { filename: 'content-hhr-sync-bundle.js' });
    const dispatch = (
      data: Record<string, unknown>,
      origin = ORIGIN,
      source: unknown = windowObject
    ) => listeners.forEach(listener => listener({ source, origin, data }));
    return { dispatch, postMessage, sendMessage, settle: responses.settle };
  };

  describe('content-hhr-sync-bundle relay · cancellation', () => {
    it('forwards a page cancellation to the service worker with the request id', async () => {
      const { dispatch, sendMessage, settle } = createHarness(async () => ({ ok: true }));

      dispatch({ type: 'HHR_RAYEN_CANCEL_SYNC_BUNDLE', requestId: 'rayen-sync-1' });
      await settle();

      expect(sendMessage).toHaveBeenCalledWith({
        type: 'RAYEN_SYNC_BUNDLE_CANCEL',
        requestId: 'rayen-sync-1',
      });
    });

    it('ignores cancellations without id or from another origin', async () => {
      const { dispatch, sendMessage, settle } = createHarness(async () => ({ ok: true }));

      dispatch({ type: 'HHR_RAYEN_CANCEL_SYNC_BUNDLE' });
      dispatch({ type: 'HHR_RAYEN_CANCEL_SYNC_BUNDLE', requestId: 'x' }, 'https://evil.example');
      await settle();

      expect(sendMessage).not.toHaveBeenCalled();
    });

    it('silences a capture the worker reports as cancelled instead of posting a late error', async () => {
      const { dispatch, postMessage, settle } = createHarness(async () => ({
        error: 'Sincronización cancelada desde HHR.',
        cancelled: true,
      }));

      dispatch({
        type: 'HHR_RAYEN_REQUEST_SYNC_BUNDLE',
        requestId: 'rayen-sync-2',
        dateStart: '2026-09-10',
        dateEnd: '2026-09-11',
      });
      await settle();

      expect(postMessage).not.toHaveBeenCalled();
    });

    it('waits for a genuinely late cancelled response before asserting silence', async () => {
      let finish!: (value: unknown) => void;
      const { dispatch, postMessage, sendMessage, settle } = createHarness(message =>
        message.type === 'RAYEN_SYNC_BUNDLE_CANCEL'
          ? Promise.resolve({ ok: true })
          : new Promise(resolve => {
              finish = resolve;
            })
      );
      dispatch({ type: 'HHR_RAYEN_REQUEST_SYNC_BUNDLE', requestId: 'delayed' });
      dispatch({ type: 'HHR_RAYEN_CANCEL_SYNC_BUNDLE', requestId: 'delayed' });
      expect(sendMessage).toHaveBeenCalledTimes(2);
      finish({ cancelled: true, error: 'Respuesta tardía.' });
      await settle();
      expect(postMessage).not.toHaveBeenCalled();
    });

    it('still surfaces a genuine capture failure as an import error', async () => {
      const { dispatch, postMessage, settle } = createHarness(async () => ({
        error: 'Una fuente se desconectó.',
        captureRetries: 1,
      }));

      dispatch({
        type: 'HHR_RAYEN_REQUEST_SYNC_BUNDLE',
        requestId: 'rayen-sync-3',
        dateStart: '2026-09-10',
        dateEnd: '2026-09-11',
      });
      await settle();

      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'HHR_RAYEN_IMPORT_ERROR',
          requestId: 'rayen-sync-3',
          error: 'Una fuente se desconectó.',
          captureRetries: 1,
        },
        ORIGIN
      );
    });

    it.each(['Fallo de transporte verificable.', 'Extension context invalidated.'])(
      'surfaces a downstream rejection while the relay remains alive: %s',
      async message => {
        const { dispatch, postMessage, settle } = createHarness(async () => {
          throw new Error(message);
        });

        dispatch({
          type: 'HHR_RAYEN_REQUEST_SYNC_BUNDLE',
          requestId: 'rayen-sync-network-error',
          dateStart: '2026-09-10',
          dateEnd: '2026-09-11',
        });
        await settle();

        expect(postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'HHR_RAYEN_IMPORT_ERROR',
            requestId: 'rayen-sync-network-error',
            error: `Error: ${message}`,
          }),
          ORIGIN
        );
      }
    );

    it('lets only the live relay answer when an invalidated context shares the same page', async () => {
      const listeners: Array<(event: PageMessage) => void> = [];
      const postMessage = vi.fn();
      const windowObject = {
        location: { origin: ORIGIN },
        removeEventListener: () => undefined,
        addEventListener: vi.fn((type: string, listener: (event: PageMessage) => void) => {
          if (type === 'message') listeners.push(listener);
        }),
        postMessage,
      };
      const responses = trackResponses();
      const settle = responses.settle;
      let resolveOld!: (value: unknown) => void;
      const oldRuntime: { id?: string; sendMessage: ReturnType<typeof vi.fn> } = {
        id: 'old-extension',
        sendMessage: vi.fn(() => responses.track(new Promise(resolve => (resolveOld = resolve)))),
      };
      const install = (runtime: typeof oldRuntime) =>
        vm.runInContext(
          relaySource,
          vm.createContext({
            window: windowObject,
            chrome: { runtime },
            console,
            HhrRayenMessageContract: {
              types: {
                SYNC_BUNDLE_REQUEST: 'RAYEN_SYNC_BUNDLE_REQUEST',
                SYNC_BUNDLE_CANCEL: 'RAYEN_SYNC_BUNDLE_CANCEL',
              },
            },
          }),
          { filename: 'content-hhr-sync-bundle.js' }
        );
      const dispatch = (requestId: string) =>
        listeners.forEach(listener =>
          listener({
            source: windowObject,
            origin: ORIGIN,
            data: {
              type: 'HHR_RAYEN_REQUEST_SYNC_BUNDLE',
              requestId,
              dateStart: '2026-09-10',
              dateEnd: '2026-09-11',
            },
          })
        );

      install(oldRuntime);
      dispatch('old-in-flight');
      oldRuntime.id = undefined;
      const currentRuntime = {
        id: 'current-extension',
        sendMessage: vi.fn(() => responses.track(Promise.resolve({ error: 'Respuesta vigente.' }))),
      };
      install(currentRuntime);
      dispatch('current-request');
      resolveOld({ error: 'Extension context invalidated.' });
      await settle();

      expect(oldRuntime.sendMessage).toHaveBeenCalledTimes(1);
      expect(currentRuntime.sendMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ requestId: 'current-request', error: 'Respuesta vigente.' }),
        ORIGIN
      );
    });
  });
});

describe('cribReportConflictResolution', () => {
  const emptyDiff = (): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
  });

  it('reconciles an unverified crib report with the actual associated discharge', () => {
    const mother = {
      ...EMPTY_PATIENT,
      bedId: 'H2C2',
      patientName: 'Madre Prueba',
      rut: '11.111.111-1',
      clinicalEpisodeId: 'mother',
      clinicalCrib: {
        ...EMPTY_PATIENT,
        bedId: 'H2C2',
        patientName: 'RN Prueba',
        rut: '',
        bedMode: 'Cuna' as const,
        clinicalEpisodeId: 'child',
      },
    };
    const record = DataFactory.createMockDailyRecord('2026-10-18', {
      beds: { H2C2: mother },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const result = selectEligibleEgresoRows(
      emptyDiff(),
      [
        {
          run: mother.rut,
          patientName: 'RN Prueba',
          bedLabel: 'Cuna H2C2',
          fechaEgreso: '18-10-2026 18:48',
          exactEpisodeVerification: 'unverified',
        } as never,
      ],
      record
    );
    expect(result.rows).toEqual([]);
    expect(result.diff.conflicts).toHaveLength(1);
    expect(result.diff.conflicts[0]).toMatchObject({
      bedId: 'H2C2',
      code: 'unverified-report-row',
    });
    const discharge = {
      bedId: 'H2C2',
      rut: mother.rut,
      patientName: mother.patientName,
      kind: 'alta',
      status: 'Vivo',
      encounterId: 'mother',
    } as CensusImportDiff['discharges'][number];
    expect(
      dropRedundantUnverifiedReportConflicts(result.diff.conflicts, [discharge], record)
    ).toHaveLength(1);
    expect(
      dropRedundantUnverifiedReportConflicts(
        result.diff.conflicts,
        [
          {
            ...discharge,
            associatedClinicalCrib: {
              clinicalEpisodeId: 'child',
              patientName: 'RN Prueba',
              rut: '',
            },
          },
        ],
        record
      )
    ).toEqual([]);
  });
});

describe('cudyrPlacementExtension', () => {
  const context = vm.createContext({ Map, Set });
  for (const file of [
    'gestion-camas-active-beds.js',
    'gestion-camas-clinical-cribs.js',
    'cudyr-placement-support.js',
  ]) {
    vm.runInContext(readFileSync(resolveExtensionPath(file), 'utf8'), context);
  }
  const api = (
    context as unknown as {
      HhrCudyrPlacementSupport: { buildPlacements: (beds: unknown[]) => CudyrSourcePlacement[] };
    }
  ).HhrCudyrPlacementSupport;
  const bed = {
    id: 91,
    name: 'Cuna H2C2',
    shortName: 'CH2C2',
    encounterId: 901,
    hospitalDepartmentId: 4,
    bedEncounterMapping: {
      id: 88,
      hospitalDepartmentId: 4,
      timeStamp: 'opaque-token',
      startDateTime: '2026-10-06T02:30:00-05:00',
      endDateTime: '0001-01-01T00:00:00+00:00',
      encounterMapping: { encounter: { id: 901 } },
    },
  };
  describe('source CUDYR bed evidence', () => {
    it('preserves source intervals and recognizes a crib independently of its parent physical bed', () => {
      expect(api.buildPlacements([bed])).toMatchObject([
        {
          clinicalEpisodeId: '901',
          bedId: 'H2C2',
          modality: 'cuna',
          currentAssignment: true,
          sourceStartAt: bed.bedEncounterMapping.startDateTime,
          sourceEndAt: bed.bedEncounterMapping.endDateTime,
        },
      ]);
    });
    it.each(['CMA R1 Hospitalizados', 'Pabellón-R1 CMA'])(
      'archives the full Eloísa name %s instead of its abbreviation',
      name => {
        expect(api.buildPlacements([{ ...bed, name, shortName: 'CMAR1' }])[0]).toMatchObject({
          sourceBedLabel: name,
          modality: 'cma',
        });
      }
    );
    it('retains a stale nested assignment as historical evidence without claiming current occupancy', () => {
      expect(api.buildPlacements([{ ...bed, encounterId: 0 }])[0].currentAssignment).toBe(false);
    });
    it.each(['CMA R1', 'CMA Pabellón', 'CMAPR1'])('preserves the CMA modality for %s', label => {
      expect(api.buildPlacements([{ ...bed, name: label, shortName: label }])[0].modality).toBe(
        'cma'
      );
    });
    it('distinguishes NEO physical hospital beds from source cribs', () => {
      expect(api.buildPlacements([{ ...bed, name: 'Neo 1', shortName: 'NEO1' }])[0]).toMatchObject({
        modality: 'hospitalizacion',
        bedId: 'NEO1',
      });
    });
    it('does not collapse different bed contexts of the same episode', () => {
      expect(api.buildPlacements([bed, bed, { ...bed, name: 'R1', shortName: 'R1' }])).toHaveLength(
        2
      );
    });
  });
});

describe('cudyrSelectedCensusAuthority', () => {
  describe('CUDYR selected census authority', () => {
    it('reads on the following morning but archives and projects into the selected census night', async () => {
      const record = asStoredDailyRecordShape({
        date: '2026-10-10',
        beds: { R1: { bedId: 'R1', patientName: 'Paciente sintético', clinicalEpisodeId: 'E1' } },
        discharges: [],
        transfers: [],
        cma: [],
        rayenSync: { runId: 'selected-run' },
      });
      const current = { id: 'current', category: 'C2', recordedAt: '2026-10-11T03:00:00-05:00' };
      const previous = { id: 'previous', category: 'D3', recordedAt: '2026-10-10T03:00:00-05:00' };
      const archive = vi.fn(async (request: ArchiveCudyrHistoryRequest) => {
        if (request.authorityDate !== record.date)
          throw new Error('Synchronization census is missing.');
        return 'persisted' as const;
      });
      const historical = vi.fn(async (_day: string, items: HistoricalCudyrBatchItem[]) =>
        items.map(item => ({
          clinicalEpisodeId: item.clinicalEpisodeId,
          persisted: true,
          changed: false,
        }))
      );
      const deps: ClinicalFillDeps = {
        diagnosticRunId: 'selected-run',
        fetchCudyrCategories: vi.fn().mockResolvedValue({
          source: 'gestion_camas',
          historyAvailable: true,
          metadataStatus: 'complete',
          observedEpisodeIds: ['E1'],
          items: [
            {
              encId: 'E1',
              source: 'gestion_camas',
              crdValue: 'C2',
              crdDateTime: current.recordedAt,
              history: [current, previous],
              observations: [current, previous],
            },
          ],
        }),
        archiveCudyrCapture: archive,
        applyHistoricalCudyrBatch: historical,
        fetchDeviceReport: vi.fn().mockResolvedValue({ base64: '' }),
        extractDeviceItems: vi.fn().mockResolvedValue([]),
        fetchHistoryScales: vi.fn().mockResolvedValue({ events: [] }),
        fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
        applyPatch: vi.fn().mockResolvedValue(undefined),
        now: () => new Date('2026-10-11T09:09:00-05:00'),
        createId: () => '00000000-0000-4000-8000-000000000001',
      };
      const summary = await runClinicalFill(record, '2026-10-11', deps);
      expect(summary.errors).toEqual([]);
      expect(archive).toHaveBeenCalledWith(
        expect.objectContaining({ authorityDate: '2026-10-10', runId: 'selected-run' })
      );
      expect(historical).toHaveBeenCalledWith('2026-10-09', [
        expect.objectContaining({ cudyr: expect.objectContaining({ category: 'D3' }) }),
      ]);
      expect(deps.applyPatch).toHaveBeenCalledWith(
        expect.objectContaining({
          'beds.R1.evaluationScores': expect.objectContaining({
            cudyr: expect.objectContaining({ category: 'C2' }),
          }),
        }),
        expect.anything()
      );
      expect(deps.fetchHistoryScales).toHaveBeenCalledWith('E1', '2026-10-11', expect.anything());
    });
  });
});
