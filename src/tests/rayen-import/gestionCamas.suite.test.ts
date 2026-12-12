import { resolveExtensionPath } from './extensionSourcePath';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { CLINICAL_CRIB_PARENT_BEDS, mapRayenBed } from '@/features/rayen-import/mapping/bedMapping';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { Specialty } from '@/types/domain/patientClassification';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('gestionCamasBridgeGeneration', () => {
  const contractSource = readFileSync(
    resolveExtensionPath('contratos/message-contract.js'),
    'utf8'
  );
  const bridgeGenerationSource = readFileSync(
    resolveExtensionPath('salud/bridge-generation.js'),
    'utf8'
  );
  const bridgeHealthSource = readFileSync(
    resolveExtensionPath('gestion-camas/gestion-camas-bridge-health.js'),
    'utf8'
  );
  const relaySource = readFileSync(
    resolveExtensionPath('contenido/content-gestioncamas.js'),
    'utf8'
  );
  const injectSource = readFileSync(
    resolveExtensionPath('gestion-camas/inject-gestioncamas.js'),
    'utf8'
  );
  const manifest = JSON.parse(readFileSync(resolveExtensionPath('manifest.json'), 'utf8')) as {
    version: string;
  };
  const generation = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  type Listener = (event: {
    source: unknown;
    origin?: string;
    data: Record<string, unknown>;
  }) => void;

  const createRelay = (documentGeneration = '') => {
    const pageListeners: Listener[] = [];
    const pageRequests: Array<Record<string, unknown>> = [];
    const runtimeMessages: Array<Record<string, unknown>> = [];
    const attributes = new Map<string, string>();
    if (documentGeneration) attributes.set('data-hhr-extension-generation', documentGeneration);
    const runtimeListeners: Array<
      (
        message: Record<string, unknown>,
        sender: unknown,
        respond: (value: unknown) => void
      ) => unknown
    > = [];
    const windowStub: Record<string, unknown> = {
      location: { origin: 'https://hospitalizado.rayensalud.cl' },
      addEventListener: (type: string, listener: Listener) => {
        if (type === 'message') pageListeners.push(listener);
      },
      removeEventListener: (_type: string, listener: Listener) => {
        const index = pageListeners.indexOf(listener);
        if (index >= 0) pageListeners.splice(index, 1);
      },
      postMessage: (message: Record<string, unknown>) => pageRequests.push(message),
    };
    const chromeRuntime = {
      getManifest: () => manifest,
      lastError: undefined,
      sendMessage: vi.fn(
        (message: Record<string, unknown>, callback?: (value: unknown) => void) => {
          if (message.type === 'RAYEN_EXTENSION_RUNTIME_CONTEXT_REQUEST') {
            callback?.({ version: manifest.version, runtimeGeneration: generation });
          } else if (message.type === 'RAYEN_GC_DOCUMENT_READY') {
            callback?.({ connectionAttemptId: '' });
          } else {
            runtimeMessages.push(message);
            callback?.({ ok: true });
          }
        }
      ),
      onMessage: {
        addListener: (listener: (typeof runtimeListeners)[number]) => {
          runtimeListeners.push(listener);
        },
      },
    };
    const context = vm.createContext({
      window: windowStub,
      document: {
        documentElement: {
          getAttribute: (name: string) => attributes.get(name) || null,
          setAttribute: (name: string, value: string) => attributes.set(name, value),
        },
      },
      chrome: { runtime: chromeRuntime },
      setTimeout,
      clearTimeout,
      Date,
      Math,
      String,
      Number,
      Boolean,
      Object,
      Promise,
    });
    vm.runInContext('var globalThis = window; ' + contractSource, context);
    vm.runInContext(bridgeGenerationSource, context);
    vm.runInContext(bridgeHealthSource, context);
    vm.runInContext(relaySource, context);

    const answerBridge = async (
      bridgeGeneration: string,
      injectVersion = manifest.version,
      pageState = 'authenticated'
    ) => {
      await vi.waitFor(() =>
        expect(pageRequests.some(item => item.type === 'RAYEN_GC_BRIDGE_STATUS_REQUEST')).toBe(true)
      );
      const request = [...pageRequests]
        .reverse()
        .find(item => item.type === 'RAYEN_GC_BRIDGE_STATUS_REQUEST') as { reqId: string };
      pageListeners.forEach(listener =>
        listener({
          source: windowStub,
          origin: 'https://hospitalizado.rayensalud.cl',
          data: {
            type: 'RAYEN_GC_BRIDGE_STATUS_RESULT',
            reqId: request.reqId,
            ready: true,
            injectVersion,
            bridgeGeneration,
            pageState,
            pageRoute: pageState === 'login' ? '#/authenticate/login' : '#/bed',
          },
        })
      );
    };
    const ping = () =>
      new Promise<Record<string, unknown>>(resolve => {
        runtimeListeners.forEach(listener =>
          listener({ type: 'RAYEN_EXTENSION_HEALTH_PING' }, {}, value => {
            resolve(value as Record<string, unknown>);
          })
        );
      });
    const requestRuntime = (message: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>(resolve => {
        runtimeListeners.forEach(listener =>
          listener(message, {}, value => resolve(value as Record<string, unknown>))
        );
      });
    const answerLatest = async (
      requestType: string,
      resultType: string,
      bridgeGeneration: string
    ) => {
      await vi.waitFor(() =>
        expect(pageRequests.some(item => item.type === requestType)).toBe(true)
      );
      const request = [...pageRequests].reverse().find(item => item.type === requestType) as {
        reqId: string;
      };
      pageListeners.forEach(listener =>
        listener({
          source: windowStub,
          origin: 'https://hospitalizado.rayensalud.cl',
          data: {
            type: resultType,
            reqId: request.reqId,
            injectVersion: manifest.version,
            bridgeGeneration,
            results: [],
          },
        })
      );
    };
    const announceSession = async (bridgeGeneration: string) => {
      await Promise.all(
        pageListeners.map(listener =>
          listener({
            source: windowStub,
            origin: 'https://hospitalizado.rayensalud.cl',
            data: {
              type: 'RAYEN_GC_SESSION_CAPTURED',
              injectVersion: manifest.version,
              bridgeGeneration,
              info: { ['to' + 'ken']: 'not-forwarded-in-test' },
            },
          })
        )
      );
    };
    return {
      ping,
      answerBridge,
      announceSession,
      requestRuntime,
      answerLatest,
      runtimeMessages,
      pageRequests,
      reinject: () => vm.runInContext(relaySource, context),
    };
  };

  describe('Gestión de Camas bridge generation', () => {
    it('al reinyectarse deja inerte el listener anterior y consulta MAIN una sola vez', async () => {
      const relay = createRelay();
      relay.reinject();
      const result = relay.ping();

      await vi.waitFor(() =>
        expect(
          relay.pageRequests.filter(item => item.type === 'RAYEN_GC_BRIDGE_STATUS_REQUEST')
        ).toHaveLength(1)
      );
      await relay.answerBridge(generation);
      await expect(result).resolves.toMatchObject({ ready: true, reason: 'connected' });
    });

    it('declares the manifest version and requires a generation on every privileged request', () => {
      expect(injectSource).toContain(`const INJECT_VERSION = '${manifest.version}';`);
      expect(injectSource).toContain('if (!bridge.current) return;');
      expect(injectSource).toContain("d.type === 'RAYEN_GC_BRIDGE_STATUS_REQUEST'");
      expect(injectSource.indexOf('BRIDGE_REQUEST_TYPES.has(data && data.type)')).toBeLessThan(
        injectSource.indexOf('bridgeRuntime.contextFor(data)')
      );
    });

    it('accepts the current bridge and rejects the same-version bridge from an old lifecycle', async () => {
      const current = createRelay();
      const currentPing = current.ping();
      await current.answerBridge(generation);
      await expect(currentPing).resolves.toMatchObject({
        ready: true,
        reason: 'connected',
        pageState: 'authenticated',
        pageRoute: '#/bed',
      });

      const stale = createRelay();
      const stalePing = stale.ping();
      await stale.answerBridge('ffffffff-1111-4222-8333-444444444444');
      await expect(stalePing).resolves.toMatchObject({ ready: false, reason: 'outdated_tab' });
    });

    it('reports the visible login page independently from bridge readiness', async () => {
      const relay = createRelay();
      const result = relay.ping();
      await relay.answerBridge(generation, manifest.version, 'login');
      await expect(result).resolves.toMatchObject({
        ready: true,
        reason: 'connected',
        pageState: 'login',
        pageRoute: '#/authenticate/login',
      });
    });

    it('keeps the original document generation across a same-version extension reload', async () => {
      const oldGeneration = 'ffffffff-1111-4222-8333-444444444444';
      const stale = createRelay(oldGeneration);
      const stalePing = stale.ping();
      await stale.answerBridge(oldGeneration);
      await expect(stalePing).resolves.toMatchObject({ ready: false, reason: 'outdated_tab' });
    });

    it('never forwards a token announcement from an old bridge generation', async () => {
      const relay = createRelay();
      await relay.announceSession('ffffffff-1111-4222-8333-444444444444');
      expect(relay.runtimeMessages).toHaveLength(0);

      await relay.announceSession(generation);
      expect(relay.runtimeMessages).toHaveLength(1);
      expect(relay.runtimeMessages[0]?.type).toBe('RAYEN_GC_SESSION_CAPTURED');
    });

    it('rejects privileged lookup results emitted by an old bridge generation', async () => {
      const relay = createRelay();
      const lookup = relay.requestRuntime({ type: 'RAYEN_GC_LOOKUP', runs: [] });
      await relay.answerLatest(
        'RAYEN_GC_LOOKUP_REQUEST',
        'RAYEN_GC_LOOKUP_RESULT',
        'ffffffff-1111-4222-8333-444444444444'
      );
      await expect(lookup).resolves.toEqual({
        error: 'Abre una pestaña nueva de Gestión de Camas: la pestaña actual está desactualizada.',
      });
    });
  });
});

describe('gestionCamasClinicalCribsExtension', () => {
  interface ClinicalCribRuntime {
    parentBedIdFromLabel: (value: string) => string | null;
    buildAssignments: (value: unknown[]) => Array<{
      encounterId: string;
      parentBedId: string;
      cribBedId: string;
    }>;
    buildActiveBedAssignments: (value: unknown[]) => Array<{
      encounterId: string;
      bedId: string;
    }>;
    enrichSnapshot: <
      T extends { encounters: Array<{ encounterId?: string; bed?: string; room?: string }> },
    >(
      snapshot: T,
      assignments: Array<{ encounterId: string; parentBedId: string }>
    ) => T;
    enrichSnapshotRequest: (
      response: Promise<{
        snapshot: { encounters: Array<{ encounterId?: string; bed?: string; room?: string }> };
      }>,
      gestionCamasRuntime: Record<string, (...args: unknown[]) => unknown>,
      fetchWithTimeout: (...args: unknown[]) => Promise<unknown>
    ) => Promise<{
      snapshot: { encounters: Array<{ encounterId?: string; bed?: string; room?: string }> };
    }>;
  }

  interface ActiveBedsRuntime {
    bedIdFromLabel: (value: string) => string | null;
    buildAssignments: (
      value: unknown[],
      isClinicalCrib: (record: Record<string, unknown>) => boolean
    ) => Array<{ encounterId: string; bedId: string }>;
  }

  const context = vm.createContext({});
  vm.runInContext(
    readFileSync(resolveExtensionPath('contratos/shared-text-dom.js'), 'utf8'),
    context
  );
  vm.runInContext(
    readFileSync(resolveExtensionPath('gestion-camas/gestion-camas-active-beds.js'), 'utf8'),
    context
  );
  vm.runInContext(
    readFileSync(resolveExtensionPath('gestion-camas/gestion-camas-clinical-cribs.js'), 'utf8'),
    context
  );
  const runtime = (context as unknown as { HhrGestionCamasClinicalCribs: ClinicalCribRuntime })
    .HhrGestionCamasClinicalCribs;
  const activeBedsRuntime = (context as unknown as { HhrGestionCamasActiveBeds: ActiveBedsRuntime })
    .HhrGestionCamasActiveBeds;
  describe('Gestión de Camas clinical-crib mapping', () => {
    it.each([...CLINICAL_CRIB_PARENT_BEDS])(
      'imports a newly created %s crib through verified extension evidence without duplicates',
      parentBedId => {
        const reference = new Date('2026-07-08T12:00:00-06:00');
        const mother: RayenEncounter = {
          encounterId: '900001',
          run: '100001314',
          firstGivenName: 'Madre',
          firstFamilyName: 'Prueba',
          birthDate: '1980-01-01',
          service: 'Área Médico Quirúrgica Indiferenciada',
          room: parentBedId,
          bed: parentBedId,
          admissionDatetime: '2026-07-08T10:00:00-06:00',
          diagnosis: 'Control',
        };
        const child: RayenEncounter = {
          ...mother,
          encounterId: '900002',
          run: '222222222',
          firstGivenName: 'RN de Madre',
          birthDate: '2026-07-08',
          room: 'Cunas',
          bed: `C${parentBedId}`,
        };
        const captured: RayenCensusSnapshot = {
          capturedAt: '2026-07-08T20:00:00-06:00',
          facilityId: 1342,
          encounters: [mother, child],
        };
        const snapshot = runtime.enrichSnapshot(
          captured,
          runtime.buildAssignments([
            { name: `Cuna ${parentBedId}`, shortName: `C${parentBedId}`, encounterId: 900002 },
          ])
        );
        expect(snapshot.encounters[1]).toMatchObject({ clinicalCribParentBedId: parentBedId });
        const current: DailyRecord = {
          date: '2026-07-08',
          beds: { [parentBedId]: rayenToPatientData(mother, reference).patient },
          discharges: [],
          transfers: [],
          cma: [],
          lastUpdated: '',
          activeExtraBeds: [],
        };
        const diff = reconcileCensus(current, snapshot, { reference });
        expect(diff.conflicts).toHaveLength(0);
        const imported = applyCensusImportDiff(current, diff, {
          idFactory: () => 'synthetic-crib',
          now: reference,
          syncRunId: `new-${parentBedId}-crib`,
        }).record;
        expect(imported.beds[parentBedId]).toMatchObject({
          clinicalEpisodeId: mother.encounterId,
          clinicalCrib: { clinicalEpisodeId: child.encounterId, specialty: Specialty.PEDIATRIA },
        });
        const repeated = reconcileCensus(imported, snapshot, { reference });
        expect(repeated.conflicts).toHaveLength(0);
        expect(repeated.admissions).toHaveLength(0);
        expect(repeated.updates).toHaveLength(0);
      }
    );

    it('keeps the extension inventory and normalization contract aligned with the app', () => {
      const extensionInventory = [...CLINICAL_CRIB_PARENT_BEDS];
      for (const parentBedId of extensionInventory) {
        const label = `Cuna ${parentBedId}`;
        expect(runtime.parentBedIdFromLabel(label)).toBe(parentBedId);
        expect(mapRayenBed({ bed: label, clinicalCribParentBedId: parentBedId })).toMatchObject({
          bedId: parentBedId,
          isClinicalCrib: true,
        });
      }
    });

    it('wires the verified bed inventory into the snapshot route', () => {
      const background = readFileSync(resolveExtensionPath('background.js'), 'utf8');
      expect(background).toContain("'gestion-camas/gestion-camas-active-beds.js'");
      expect(background).toContain("'gestion-camas/gestion-camas-clinical-cribs.js'");
      const activeBedsSource = readFileSync(
        resolveExtensionPath('gestion-camas/gestion-camas-active-beds.js'),
        'utf8'
      );
      expect(activeBedsSource).toContain('/facility/${encodeURIComponent(record.facId)}/beds');
      expect(background).toContain('HhrGestionCamasClinicalCribs.enrichSnapshotRequest(');
    });

    it.each([
      ['CH1C1', 'H1C1'],
      ['CH1C2', 'H1C2'],
      ['CH2C1', 'H2C1'],
      ['CH2C2', 'H2C2'],
      ['CH3C1', 'H3C1'],
      ['CH3C2', 'H3C2'],
      ['CH4C1', 'H4C1'],
      ['CH4C2', 'H4C2'],
      ['CH5C1', 'H5C1'],
      ['CH5C2', 'H5C2'],
      ['CH6C1', 'H6C1'],
      ['CH6C2', 'H6C2'],
      ['C-R1', 'R1'],
      ['C-R2', 'R2'],
      ['C-R3', 'R3'],
      ['C-R4', 'R4'],
      ['CNEO1', 'NEO1'],
      ['CNeo2', 'NEO2'],
    ])('maps a crib %s to parent bed %s', (label, parentBedId) => {
      expect(runtime.parentBedIdFromLabel(label)).toBe(parentBedId);
    });

    it('accepts the descriptive Gestion de Camas name without treating a principal bed as a crib', () => {
      expect(runtime.parentBedIdFromLabel('Cuna H5C1')).toBe('H5C1');
      expect(runtime.parentBedIdFromLabel('H5C1')).toBeNull();
    });

    it('projects current physical occupancy by episode and excludes attached cribs', () => {
      expect(activeBedsRuntime.bedIdFromLabel('CMA R2')).toBe('R2');
      expect(activeBedsRuntime.bedIdFromLabel('Cama H2C2')).toBe('H2C2');
      expect(
        runtime.buildActiveBedAssignments([
          { name: 'Cama H2C2', shortName: 'H2C2', encounterId: 142201 },
          { name: 'CMA R2', shortName: 'CMAR2', encounterId: 142202 },
          { name: 'Cuna H5C1', shortName: 'CH5C1', encounterId: 142203 },
        ])
      ).toEqual([
        { encounterId: '142201', bedId: 'H2C2' },
        { encounterId: '142202', bedId: 'R2' },
      ]);
    });

    it('rejects unknown physical parents and ignores free records', () => {
      expect(runtime.parentBedIdFromLabel('Cuna H7C1')).toBeNull();
      expect(
        runtime.buildAssignments([
          { name: 'Cuna H5C1', shortName: 'CH5C1', encounterId: 141814 },
          { name: 'Cuna R1', shortName: 'C-R1', encounterId: 0 },
          { name: 'Cuna H7C1', shortName: 'CH7C1', encounterId: 999 },
        ])
      ).toEqual([{ encounterId: '141814', parentBedId: 'H5C1', cribBedId: 'CH5C1' }]);
    });

    it('adds only the verified parent relation to the matching Ficha encounter', () => {
      const snapshot = {
        capturedAt: '2026-07-20T13:00:00-06:00',
        encounters: [
          { encounterId: '141814', bed: 'CH5C1' },
          { encounterId: '141815', bed: 'CH7C1' },
        ],
      };

      expect(
        runtime.enrichSnapshot(snapshot, [
          { encounterId: '141814', parentBedId: 'H5C1' },
          { encounterId: '141815', parentBedId: 'H7C1' },
        ])
      ).toEqual({
        ...snapshot,
        encounters: [
          { encounterId: '141814', bed: 'CH5C1', clinicalCribParentBedId: 'H5C1' },
          { encounterId: '141815', bed: 'CH7C1' },
        ],
      });
    });

    it('does not join a later bed assignment to a snapshot captured before a crib move', () => {
      const snapshot = { encounters: [{ encounterId: '141814', bed: 'CH5C2' }] };
      expect(
        runtime.enrichSnapshot(snapshot, [{ encounterId: '141814', parentBedId: 'H5C1' }])
      ).toEqual(snapshot);
    });

    it('enriches from an authenticated bed inventory and degrades safely when unavailable', async () => {
      const snapshotResponse = {
        snapshot: { encounters: [{ encounterId: '141814', bed: 'CH5C1' }] },
      };
      const gestionCamasRuntime = {
        resolveSession: async () => ({
          record: { apiBase: 'https://hospital.test/api', facId: 1342, token: 'secret' },
        }),
        classifyRejection: async () => 'forbidden',
        markSessionVerified: async () => true,
      };
      const fetchWithTimeout = async () => ({
        ok: true,
        json: async () => [
          { shortName: 'CH5C1', encounterId: 141814 },
          { shortName: 'R2', encounterId: 141900 },
        ],
      });

      await expect(
        runtime.enrichSnapshotRequest(
          Promise.resolve(snapshotResponse),
          gestionCamasRuntime,
          fetchWithTimeout
        )
      ).resolves.toEqual({
        snapshot: {
          encounters: [
            {
              encounterId: '141814',
              bed: 'CH5C1',
              clinicalCribParentBedId: 'H5C1',
            },
          ],
          activeBedAssignments: [{ encounterId: '141900', bedId: 'R2' }],
        },
      });

      await expect(
        runtime.enrichSnapshotRequest(
          Promise.resolve(snapshotResponse),
          { ...gestionCamasRuntime, resolveSession: async () => ({ record: null }) },
          async () => {
            throw new Error('must not fetch');
          }
        )
      ).resolves.toEqual(snapshotResponse);

      await expect(
        runtime.enrichSnapshotRequest(
          Promise.resolve(snapshotResponse),
          {
            ...gestionCamasRuntime,
            resolveSession: async () => {
              throw new Error('storage');
            },
          },
          async () => {
            throw new Error('must not fetch');
          }
        )
      ).resolves.toEqual(snapshotResponse);
    });
  });
});
