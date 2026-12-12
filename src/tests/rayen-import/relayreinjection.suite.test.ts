import { createFixture, MANIFEST, runtimeModule } from './relayReinjectionHarness';
import { EMPTY_PATIENT } from '@/constants/patient';
import type {
  AdmissionEntry,
  ConflictEntry,
  DischargeEntry,
} from '@/features/rayen-import/contracts/censusImportDiff';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import { resolveReleasedBedPlacements } from '@/features/rayen-import/domain/resolveReleasedBedPlacements';
import { describe, expect, it, vi } from 'vitest';

describe('relayReinjectionMainHealthExtension', () => {
  describe('Ficha MAIN reader health after an idle worker wake', () => {
    it('repairs the inner reader even while its outer relay and UI still answer', async () => {
      const { runtime, chromeApi, executeScript } = createFixture();
      let mainReady = false;
      chromeApi.tabs.sendMessage.mockImplementation(
        async (tabId: number, message?: { type?: string }) => {
          if (message?.type === 'RAYEN_EXTENSION_MAIN_PING') return { mainReady };
          if (message?.type === 'RAYEN_EXTENSION_FICHA_UI_PING')
            return { uiReady: true, uiBuildVersion: MANIFEST.version };
          if (message?.type === 'RAYEN_EXTENSION_INDICATOR_PING') return { indicatorReady: true };
          return { relayReady: tabId === 5 ? 'fichamedico' : tabId === 6 ? 'gestioncamas' : 'hhr' };
        }
      );
      executeScript.mockImplementation(async injection => {
        if (injection.world === 'MAIN' && injection.target.tabId === 5) mainReady = true;
        return undefined;
      });

      await expect(runtime.repairActivatedTab(5)).resolves.toEqual({ injected: true });
      expect(executeScript).toHaveBeenCalledWith({
        target: { tabId: 5, allFrames: false },
        world: 'MAIN',
        files: expect.arrayContaining([
          'salud/bridge-generation-main.js',
          'fichamedico/inject-fichamedico.js',
          'ficha/hhr-ficha-signature-main.js',
        ]),
      });
      expect(chromeApi.tabs.sendMessage).toHaveBeenCalledWith(5, {
        type: 'RAYEN_EXTENSION_MAIN_PING',
      });
    });

    it('leaves an incompatible retained reader for the safe new-tab repair action', async () => {
      const { runtime, chromeApi, executeScript } = createFixture();
      chromeApi.tabs.sendMessage.mockImplementation(
        async (tabId: number, message?: { type?: string }) => {
          if (message?.type === 'RAYEN_EXTENSION_MAIN_PING') {
            return { mainReady: false, reason: 'incompatible_reader' };
          }
          if (message?.type === 'RAYEN_EXTENSION_FICHA_UI_PING')
            return { uiReady: true, uiBuildVersion: MANIFEST.version };
          return { relayReady: tabId === 5 ? 'fichamedico' : 'hhr' };
        }
      );

      await expect(runtime.repairActivatedTab(5)).resolves.toEqual({
        injected: false,
        healthy: false,
        reason: 'incompatible_reader',
      });
      expect(executeScript).not.toHaveBeenCalled();
    });

    it('does not repeatedly reinject when a retained reader cannot prove compatibility', async () => {
      const { runtime, chromeApi, executeScript } = createFixture();
      chromeApi.tabs.sendMessage.mockImplementation(
        async (tabId: number, message?: { type?: string }) => {
          if (message?.type === 'RAYEN_EXTENSION_MAIN_PING') {
            return { mainReady: false, reason: 'unverified_reader' };
          }
          if (message?.type === 'RAYEN_EXTENSION_FICHA_UI_PING')
            return { uiReady: true, uiBuildVersion: MANIFEST.version };
          return { relayReady: tabId === 5 ? 'fichamedico' : 'hhr' };
        }
      );

      await expect(runtime.repairActivatedTab(5)).resolves.toEqual({
        injected: false,
        healthy: false,
        reason: 'unverified_reader',
      });
      await runtime.repairActivatedTab(5);
      expect(executeScript).not.toHaveBeenCalled();
    });
  });
});

describe('relayReinjectionResilienceExtension', () => {
  describe('relay reinjection resilience (extension)', () => {
    it('restores HHR before waiting for a slow Ficha tab on worker startup', async () => {
      const { runtime, chromeApi, executeScript } = createFixture();
      const originalQuery = chromeApi.tabs.query.getMockImplementation();
      let releaseFicha: (() => void) | undefined;
      chromeApi.tabs.query.mockImplementation(async options => {
        if (options.url.includes('https://fichamedico.rayensalud.cl/*')) {
          await new Promise<void>(resolve => {
            releaseFicha = resolve;
          });
        }
        return originalQuery!(options);
      });

      const recovery = runtime.reinjectRelays();
      await vi.waitFor(() =>
        expect(
          executeScript.mock.calls.some(
            ([injection]) => injection.target.tabId === 8 && Boolean(injection.files)
          )
        ).toBe(true)
      );
      expect(chromeApi.tabs.query.mock.calls[0][0].url).toContain('http://localhost:3001/*');
      releaseFicha?.();
      await recovery;
    });

    it('repairs a missing Camas receiver during a health check without touching healthy tabs', async () => {
      const { runtime, chromeApi, executeScript, onReinjected } = createFixture();
      let missing = true;
      chromeApi.tabs.sendMessage.mockImplementation(
        async (tabId: number, message?: { type?: string }) => {
          if (tabId === 6 && message?.type === 'RAYEN_EXTENSION_RELAY_PING' && missing) {
            missing = false;
            throw new Error('Receiving end does not exist');
          }
          if (message?.type === 'RAYEN_EXTENSION_INDICATOR_PING') return { indicatorReady: true };
          return { relayReady: tabId === 6 ? 'gestioncamas' : 'hhr' };
        }
      );

      await expect(
        runtime.repairMissingRelay('contenido/content-gestioncamas.js')
      ).resolves.toEqual({
        injectedTabs: 1,
        failedTabs: 0,
        complete: true,
      });
      expect(chromeApi.tabs.query).toHaveBeenCalledTimes(1);
      expect(executeScript.mock.calls.every(([injection]) => injection.target.tabId === 6)).toBe(
        true
      );
      expect(onReinjected).toHaveBeenCalledWith(1);
    });

    it('reinyecta una interfaz Ficha anterior aunque el relé y su ping aún respondan', async () => {
      const { runtime, chromeApi, executeScript } = createFixture();
      let uiBuildVersion = '0.48.32';
      chromeApi.tabs.sendMessage.mockImplementation(
        async (tabId: number, message?: { type?: string }) => {
          if (message?.type === 'RAYEN_EXTENSION_FICHA_UI_PING')
            return { uiReady: true, uiBuildVersion };
          if (message?.type === 'RAYEN_EXTENSION_MAIN_PING') return { mainReady: true };
          return { relayReady: tabId === 5 ? 'fichamedico' : 'hhr' };
        }
      );
      executeScript.mockImplementation(async injection => {
        if (injection.files?.includes('contenido/content-prescription-print.js'))
          uiBuildVersion = MANIFEST.version;
        return undefined;
      });

      await expect(runtime.repairActivatedTab(5)).resolves.toEqual({ injected: true });
      expect(executeScript).toHaveBeenCalledWith({
        target: { tabId: 5, allFrames: false },
        files: MANIFEST.content_scripts[6].js,
      });
    });
  });
});

describe('relayReinjectionTabEventsExtension', () => {
  describe('restored clinical tabs (extension)', () => {
    it('registra onStartup y no duplica la inspección mientras arranca Chrome', async () => {
      const { runtime, chromeApi, startupListeners, sessionState } = createFixture();
      sessionState[runtimeModule.STORAGE_KEY] = MANIFEST.version;
      let release!: (value: Record<string, unknown>) => void;
      chromeApi.storage.session.get.mockImplementationOnce(
        () =>
          new Promise(resolve => {
            release = resolve;
          })
      );

      expect(runtime.start()).toBe(true);
      expect(startupListeners).toHaveLength(1);
      startupListeners[0]();
      release({ [runtimeModule.STORAGE_KEY]: MANIFEST.version });
      await vi.waitFor(() => expect(chromeApi.storage.session.get).toHaveBeenCalledTimes(1));
    });

    it('repara una pestaña restaurada después del primer barrido y comparte la activación', async () => {
      const {
        runtime,
        chromeApi,
        executeScript,
        onReinjected,
        updatedListeners,
        activatedListeners,
        sessionState,
      } = createFixture();
      sessionState[runtimeModule.STORAGE_KEY] = MANIFEST.version;
      chromeApi.tabs.query.mockResolvedValue([]);
      expect(runtime.start()).toBe(true);
      await runtime.ensureReinjected();
      executeScript.mockClear();
      let receiverReady = false;
      chromeApi.tabs.sendMessage.mockImplementation(
        async (tabId: number, message?: { type?: string }) => {
          if (message?.type === 'RAYEN_EXTENSION_INDICATOR_PING') return { indicatorReady: true };
          if (message?.type === 'RAYEN_EXTENSION_FICHA_UI_PING')
            return { uiReady: true, uiBuildVersion: MANIFEST.version };
          if (message?.type === 'RAYEN_EXTENSION_MAIN_PING') return { mainReady: true };
          if (tabId === 6 && !receiverReady) throw new Error('Receiving end does not exist');
          return { relayReady: tabId === 6 ? 'gestioncamas' : 'hhr' };
        }
      );
      executeScript.mockImplementation(async () => {
        receiverReady = true;
        return undefined;
      });

      updatedListeners[0](
        6,
        { status: 'loading' },
        { url: 'https://hospitalizado.rayensalud.cl/#/bed' }
      );
      updatedListeners[0](9, { status: 'complete' }, { url: 'http://10.4.69.90/syslab/index.php' });
      expect(executeScript).not.toHaveBeenCalled();
      updatedListeners[0](
        6,
        { status: 'complete' },
        { url: 'https://hospitalizado.rayensalud.cl/#/bed' }
      );
      activatedListeners[0]({ tabId: 6 });
      await vi.waitFor(() => expect(onReinjected).toHaveBeenCalledWith(1));
      expect(executeScript).toHaveBeenCalledTimes(2);
      expect(onReinjected).toHaveBeenCalledTimes(1);
      expect(chromeApi.tabs.get).toHaveBeenCalledWith(6);
    });

    it('comprueba de nuevo una pestaña HHR tras reanudarla sin reinyectar si sigue sana', async () => {
      const {
        runtime,
        chromeApi,
        executeScript,
        updatedListeners,
        activatedListeners,
        sessionState,
      } = createFixture();
      sessionState[runtimeModule.STORAGE_KEY] = MANIFEST.version;
      expect(runtime.start()).toBe(true);
      await runtime.ensureReinjected();
      executeScript.mockClear();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        updatedListeners[0](8, { status: 'complete' }, { url: 'http://localhost:3001/census' });
        activatedListeners[0]({ tabId: 8 });
        await vi.waitFor(() => expect(chromeApi.tabs.get).toHaveBeenCalledTimes(attempt + 1));
      }
      expect(executeScript).not.toHaveBeenCalled();
    });
  });
});

describe('releasedBedDischargeAwareVeto', () => {
  // Revisión adversarial de #314: al darle cama al conflicto de fecha inválida, una
  // fila válida + una fila rota del MISMO RUN dejaban un conflicto de revisión en la
  // cama y `hasSiblingConflict` vetaba la promoción del ingreso a una cama que el
  // informe sí liberó (cama vacía en HHR, ingreso sin ubicar). Un conflicto de
  // revisión sobre el RUN que egresa de esa cama no veta la cama.

  const OCCUPANT_RUN = '11.111.111-1';

  const incoming: RayenEncounter = {
    encounterId: '3001',
    run: '33.333.333-3',
    firstGivenName: 'Nuevo',
    firstFamilyName: 'Ingreso',
    service: 'Medicina',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-09-02T09:00:00-04:00',
  };

  const blockedAdmission: AdmissionEntry = {
    bedId: 'H5C1',
    patient: {
      ...EMPTY_PATIENT,
      bedId: 'H5C1',
      patientName: 'Nuevo Ingreso',
      rut: '33.333.333-3',
      clinicalEpisodeId: '3001',
    },
    isCma: false,
    source: incoming,
  };

  const occupiedConflict: ConflictEntry = {
    bedId: 'H5C1',
    rut: '33.333.333-3',
    patientName: 'Nuevo Ingreso',
    code: 'occupied-local-bed',
    blockedAdmission,
    reason: 'La cama H5C1 ya está ocupada por Pedro Legacy.',
    source: incoming,
  };

  const occupantDischarge: DischargeEntry = {
    bedId: 'H5C1',
    rut: OCCUPANT_RUN,
    patientName: 'Pedro Legacy',
    kind: 'alta',
    status: 'Vivo',
    reason: 'administrative-discharge',
    encounterId: '1001',
  };

  const reviewConflict = (rut: string): ConflictEntry => ({
    bedId: 'H5C1',
    rut,
    patientName: 'Pedro Legacy',
    reason: `El informe de Gestión de Camas contiene una fecha/hora de egreso inválida para el RUN ${rut}; no se aplicó.`,
  });

  describe('resolveReleasedBedPlacements · conflicto de revisión sobre el RUN que egresa', () => {
    it('no veta la cama: el ingreso retenido se promueve y el conflicto sigue visible', () => {
      const review = reviewConflict(OCCUPANT_RUN);
      const result = resolveReleasedBedPlacements(
        [],
        [],
        [occupantDischarge],
        [occupiedConflict, review]
      );

      expect(result.admissions.map(entry => entry.patient.clinicalEpisodeId)).toEqual(['3001']);
      expect(result.conflicts).toEqual([review]);
    });

    it('un conflicto de revisión de OTRO RUN en la misma cama sigue vetando la promoción', () => {
      const review = reviewConflict('22.222.222-2');
      const result = resolveReleasedBedPlacements(
        [],
        [],
        [occupantDischarge],
        [occupiedConflict, review]
      );

      expect(result.admissions).toEqual([]);
      expect(result.conflicts).toEqual([occupiedConflict, review]);
    });

    it('un ocupante manual sin episodio (ocupante esperado observado) libera la cama por RUN; sin ocupante esperado sigue siendo desconocido', () => {
      const legacyDischarge: DischargeEntry = {
        ...occupantDischarge,
        encounterId: undefined,
        expectedOccupant: {
          rut: OCCUPANT_RUN,
          admissionDate: '2026-08-30',
          admissionTime: '09:00',
        },
      };
      const released = resolveReleasedBedPlacements([], [], [legacyDischarge], [occupiedConflict]);
      expect(released.admissions.map(entry => entry.patient.clinicalEpisodeId)).toEqual(['3001']);
      expect(released.conflicts).toEqual([]);

      const unknownProvenance: DischargeEntry = { ...occupantDischarge, encounterId: undefined };
      const kept = resolveReleasedBedPlacements([], [], [unknownProvenance], [occupiedConflict]);
      expect(kept.admissions).toEqual([]);
      expect(kept.conflicts).toEqual([occupiedConflict]);

      // Sin sello de ingreso el apply no podría verificar la identidad: la vista previa
      // no promete la promoción (sigue «unknown»).
      const unstamped: DischargeEntry = {
        ...legacyDischarge,
        expectedOccupant: { rut: OCCUPANT_RUN, admissionDate: '2026-08-30', admissionTime: '' },
      };
      const held = resolveReleasedBedPlacements([], [], [unstamped], [occupiedConflict]);
      expect(held.admissions).toEqual([]);
      expect(held.conflicts).toEqual([occupiedConflict]);
    });

    it.each([
      {
        name: 'el ingreso coincide con la huella esperada',
        incomingRun: OCCUPANT_RUN,
        reportRun: '22.222.222-2',
      },
      {
        name: 'el ingreso coincide con el RUN divergente del reporte',
        incomingRun: '22.222.222-2',
        reportRun: '22.222.222-2',
      },
    ])(
      'mantiene la cama bloqueada si reporte y huella divergen: $name',
      ({ incomingRun, reportRun }) => {
        const divergentAdmission: AdmissionEntry = {
          ...blockedAdmission,
          patient: { ...blockedAdmission.patient, rut: incomingRun },
          source: { ...incoming, run: incomingRun },
        };
        const divergentConflict: ConflictEntry = {
          ...occupiedConflict,
          rut: incomingRun,
          blockedAdmission: divergentAdmission,
        };
        const divergentDischarge: DischargeEntry = {
          ...occupantDischarge,
          rut: reportRun,
          encounterId: undefined,
          expectedOccupant: {
            rut: OCCUPANT_RUN,
            admissionDate: '2026-08-30',
            admissionTime: '09:00',
          },
        };

        const result = resolveReleasedBedPlacements(
          [],
          [],
          [divergentDischarge],
          [divergentConflict]
        );

        expect(result.admissions).toEqual([]);
        expect(result.conflicts).toEqual([divergentConflict]);
      }
    );
  });
});
