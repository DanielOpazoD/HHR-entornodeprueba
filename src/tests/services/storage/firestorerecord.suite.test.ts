import {
  prepareFirestorePartialData,
  stripInheritedAuthorityRepair,
} from '@/services/storage/firestore/firestoreRecordWritePatchPolicy';
import type {
  IndexedDbDatabaseLike,
  IndexedDbTableMap,
} from '@/services/storage/indexeddb/indexedDbContracts';
import {
  assignIndexedDbMockTables,
  attachIndexedDbWarningBindings,
  createIndexedDbDatabaseOrFallback,
  recoverIndexedDbInitialOpenFailure,
} from '@/services/storage/indexeddb/indexedDbRecovery';
import { describe, expect, it, vi } from 'vitest';

describe('firestoreRecordWritePatchPolicy', () => {
  describe('firestoreRecordWritePatchPolicy', () => {
    it('keeps whole-object day fields and atomic movement beds unflattened for the server', () => {
      const rayenSync = {
        runId: 'run-1',
        at: '2026-08-29T10:00:00.000Z',
        by: 'HHR',
        status: 'complete',
      };
      const staffingDetailsV1 = { day: { nurses: [], tens: [] }, night: { nurses: [], tens: [] } };
      const emptyBed = { bedId: 'R1', patientName: '', rut: '' };
      expect(
        prepareFirestorePartialData({
          partialData: { rayenSync, staffingDetailsV1, rayenSyncHistory: [] },
          clinicalEventsOnlyPatch: false,
          intentionalBedClear: undefined,
        })
      ).toEqual({ rayenSync, staffingDetailsV1, rayenSyncHistory: [] });
      expect(
        prepareFirestorePartialData({
          partialData: { discharges: [{ id: 'd-1' }], 'beds.R1': emptyBed },
          clinicalEventsOnlyPatch: false,
          intentionalBedClear: undefined,
        })
      ).toEqual({ discharges: [{ id: 'd-1' }], 'beds.R1': emptyBed });
    });

    it('keeps inherited invariant repairs scoped to the semantic authority and touched beds', () => {
      expect(
        stripInheritedAuthorityRepair(
          { handoffNovedadesNightShift: 'B2', 'beds.R1.patientName': '', 'beds.R2': {} },
          ['handoffNovedadesNightShift']
        )
      ).toEqual({ handoffNovedadesNightShift: 'B2' });

      expect(
        stripInheritedAuthorityRepair(
          { 'beds.R1.pathology': 'DX', 'beds.R1.admissionDate': '2026-12-30', 'beds.R2': {} },
          ['beds.R1.pathology']
        )
      ).toEqual({ 'beds.R1.pathology': 'DX' });

      expect(
        stripInheritedAuthorityRepair(
          {
            discharges: [{ id: 'd-1' }],
            'beds.R4': { bedId: 'R4', patientName: '' },
            'beds.R4.clinicalEpisodeId': '',
            'beds.R1': { bedId: 'R1', patientName: '' },
          },
          ['discharges', 'beds.R4']
        )
      ).toEqual({
        discharges: [{ id: 'd-1' }],
        'beds.R4': { bedId: 'R4', patientName: '' },
        'beds.R4.clinicalEpisodeId': '',
      });
    });

    it('omits Rayen-owned fields from a manual clinical crib creation', () => {
      const result = prepareFirestorePartialData({
        partialData: {
          'beds.R1.clinicalCrib': {
            bedId: 'R1',
            bedMode: 'Cuna',
            patientName: 'RN de Paciente',
            devices: [],
            deviceDetails: { VVP: { installationDate: '2026-08-29' } },
            deviceInstanceHistory: [],
            evaluationScores: { braden: { total: 12 } },
            vitalSigns: { heartRate: 80 },
            vitalSignsHistory: [],
            clinicalSyncCheckpoint: { version: 1, sources: {} },
          },
          'beds.R1.hasCompanionCrib': false,
        },
        clinicalEventsOnlyPatch: false,
        intentionalBedClear: undefined,
        clinicalCribCreate: true,
      });

      expect(result).toMatchObject({
        'beds.R1.clinicalCrib.bedId': 'R1',
        'beds.R1.clinicalCrib.bedMode': 'Cuna',
        'beds.R1.clinicalCrib.patientName': 'RN de Paciente',
        'beds.R1.hasCompanionCrib': false,
      });
      expect(
        Object.keys(result).filter(path =>
          [
            'devices',
            'deviceDetails',
            'deviceInstanceHistory',
            'evaluationScores',
            'vitalSigns',
            'vitalSignsHistory',
            'clinicalSyncCheckpoint',
          ].some(
            field =>
              path === `beds.R1.clinicalCrib.${field}` ||
              path.startsWith(`beds.R1.clinicalCrib.${field}.`)
          )
        )
      ).toEqual([]);
    });

    it('los objetos de autoridad clínica viajan atómicos, sin aplanarse en sub-rutas', () => {
      // Verificado en vivo (31-08): aplanar upcChecklist en rutas de 4 segmentos
      // hacía que dejaran de clasificar como clínicas y la separación de
      // autoridades rechazaba la clasificación UPC completa.
      const checklist = {
        uciCriteria: ['uci_vmi'],
        utiCriteria: [],
        classification: 'UPC_UCI',
        evaluatedAt: '2026-08-31T00:00:00Z',
        evaluatedForDate: '2026-08-31',
        evaluatedBedId: 'R3',
        reviewRequired: false,
        responsibleNurse: { name: 'Enfermera de prueba', shift: 'day', source: 'assigned' },
        evaluatedBy: { uid: 'u1', displayName: 'Dra. Prueba' },
      };
      const result = prepareFirestorePartialData({
        partialData: {
          'beds.R3.upcChecklist': checklist,
          'beds.R3.isUPC': true,
          'bedTypeOverrides.R3': 'UCI',
          dateTimestamp: 123,
        },
        clinicalEventsOnlyPatch: false,
        intentionalBedClear: undefined,
      });

      expect(result['beds.R3.upcChecklist']).toEqual(checklist);
      expect(result['beds.R3.isUPC']).toBe(true);
      expect(result['bedTypeOverrides.R3']).toBe('UCI');
      expect(Object.keys(result).filter(path => path.startsWith('beds.R3.upcChecklist.'))).toEqual(
        []
      );
    });

    it('la forma anidada del mismo parche clínico también conserva el objeto atómico', () => {
      const result = prepareFirestorePartialData({
        partialData: {
          beds: { R3: { upcChecklist: { classification: 'UPC_UTI' }, isUPC: true } },
        },
        clinicalEventsOnlyPatch: false,
        intentionalBedClear: undefined,
      });

      expect(result['beds.R3.upcChecklist']).toEqual({ classification: 'UPC_UTI' });
      expect(result['beds.R3.isUPC']).toBe(true);
    });

    it('los objetos NO clínicos (deviceDetails) se siguen aplanando como siempre', () => {
      const result = prepareFirestorePartialData({
        partialData: {
          'beds.R3.deviceDetails': { LA: { installationDate: '2026-08-31' } },
        },
        clinicalEventsOnlyPatch: false,
        intentionalBedClear: undefined,
      });

      expect(result['beds.R3.deviceDetails.LA.installationDate']).toBe('2026-08-31');
      expect(result).not.toHaveProperty(['beds.R3.deviceDetails']);
    });

    it('does not strip Rayen fields from unrelated patches', () => {
      const result = prepareFirestorePartialData({
        partialData: { 'beds.R1.devices': ['VVP'] },
        clinicalEventsOnlyPatch: false,
        intentionalBedClear: undefined,
      });

      expect(result).toEqual({ 'beds.R1.devices': ['VVP'] });
    });

    it('also strips owned fields from object-shaped clinical crib creation patches', () => {
      const result = prepareFirestorePartialData({
        partialData: {
          beds: {
            R1: {
              clinicalCrib: {
                bedMode: 'Cuna',
                patientName: 'RN de Paciente',
                devices: [],
                deviceDetails: { VVP: { installationDate: '2026-08-29' } },
                vitalSigns: { heartRate: 80 },
              },
            },
          },
        },
        clinicalEventsOnlyPatch: false,
        intentionalBedClear: undefined,
        clinicalCribCreate: true,
      });

      expect(result).toMatchObject({
        'beds.R1.clinicalCrib.bedMode': 'Cuna',
        'beds.R1.clinicalCrib.patientName': 'RN de Paciente',
      });
      expect(Object.keys(result).some(path => path.includes('clinicalCrib.devices'))).toBe(false);
      expect(Object.keys(result).some(path => path.includes('clinicalCrib.deviceDetails'))).toBe(
        false
      );
      expect(Object.keys(result).some(path => path.includes('clinicalCrib.vitalSigns'))).toBe(
        false
      );
    });

    it('preserves clinical fields when updating an existing crib root object', () => {
      const result = prepareFirestorePartialData({
        partialData: {
          'beds.R1.clinicalCrib': {
            bedMode: 'Cuna',
            patientName: 'RN vigente',
            devices: ['VVP'],
            vitalSigns: { heartRate: 80 },
          },
        },
        clinicalEventsOnlyPatch: false,
        intentionalBedClear: undefined,
      });

      expect(result).toMatchObject({
        'beds.R1.clinicalCrib.devices': ['VVP'],
        'beds.R1.clinicalCrib.vitalSigns.heartRate': 80,
      });
    });
  });
});

describe('indexedDbDatabaseLifecycle', () => {
  const createTable = (name: string) => ({ name });

  const createDatabase = (): IndexedDbTableMap =>
    ({
      dailyRecords: createTable('dailyRecords-real'),
      catalogs: createTable('catalogs-real'),
      errorLogs: createTable('errorLogs-real'),
      auditLogs: createTable('auditLogs-real'),
      settings: createTable('settings-real'),
      syncQueue: createTable('syncQueue-real'),
    }) as unknown as IndexedDbTableMap;

  const createMockDatabase = (): IndexedDbDatabaseLike =>
    ({
      dailyRecords: createTable('dailyRecords-mock'),
      catalogs: createTable('catalogs-mock'),
      errorLogs: createTable('errorLogs-mock'),
      auditLogs: createTable('auditLogs-mock'),
      settings: createTable('settings-mock'),
      syncQueue: createTable('syncQueue-mock'),
      isOpen: () => true,
      open: () => Promise.resolve(),
      on: () => undefined,
    }) as unknown as IndexedDbDatabaseLike;

  describe('indexedDbDatabaseLifecycle', () => {
    it('assigns every mock table to the active database instance', () => {
      const database = createDatabase();
      const mockDatabase = createMockDatabase();

      assignIndexedDbMockTables(database, mockDatabase);

      expect(database).toMatchObject({
        dailyRecords: mockDatabase.dailyRecords,
        catalogs: mockDatabase.catalogs,
        errorLogs: mockDatabase.errorLogs,
        auditLogs: mockDatabase.auditLogs,
        settings: mockDatabase.settings,
        syncQueue: mockDatabase.syncQueue,
      });
    });

    it('activates mock fallback and records telemetry when database construction fails', () => {
      const constructionError = new Error('indexeddb unavailable');
      const mockDatabase = createMockDatabase();
      const recordRecoveryFailure = vi.fn();
      const recordFallbackMode = vi.fn();

      const outcome = createIndexedDbDatabaseOrFallback({
        createDatabase: () => {
          throw constructionError;
        },
        createMockDatabase: () => mockDatabase,
        attachDatabaseEvents: vi.fn(),
        recordRecoveryFailure,
        recordFallbackMode,
        getBudgetSnapshot: () => ({ maxAttempts: 6 }),
      });

      expect(outcome).toEqual({
        database: mockDatabase,
        fallbackMode: true,
      });
      expect(recordRecoveryFailure).toHaveBeenCalledWith(constructionError);
      expect(recordFallbackMode).toHaveBeenCalledWith(
        'construct_failed',
        'IndexedDB no pudo inicializarse y se activo el modo fallback local.',
        { maxAttempts: 6 }
      );
    });
  });
});

describe('indexedDbInitialOpenRecoveryController', () => {
  interface FakeDatabase {
    id: string;
  }

  const createOptions = (error: unknown, mockDatabase: FakeDatabase) => ({
    error,
    activateMockFallback: vi.fn(() => mockDatabase),
    recordRecoveryNotice: vi.fn(),
    recordFallbackMode: vi.fn(),
    getBudgetSnapshot: vi.fn(() => ({ maxAttempts: 6 })),
  });

  describe('indexedDbInitialOpenRecoveryController', () => {
    it.each([
      ['UnknownError', 'Temporary open failure'],
      ['VersionError', 'The requested version is less than the existing version'],
      ['UnknownError', 'Internal error opening backing store for indexedDB.open.'],
    ])(
      'keeps HangaRoaDB on %s and works in memory with background recovery',
      async (name, message) => {
        const mockDatabase = { id: 'in-memory' };
        const options = createOptions({ name, message }, mockDatabase);

        const outcome = await recoverIndexedDbInitialOpenFailure(options);

        expect(options.recordRecoveryNotice).toHaveBeenCalledWith(
          'indexeddb_initial_open_failed',
          expect.stringContaining('sin borrar la base local'),
          expect.objectContaining({ errorName: name, errorMessage: message, maxAttempts: 6 })
        );
        expect(options.recordFallbackMode).toHaveBeenCalledWith(
          name,
          message,
          expect.objectContaining({ maxAttempts: 6 })
        );
        expect(options.activateMockFallback).toHaveBeenCalledTimes(1);
        expect(outcome).toEqual({
          database: mockDatabase,
          fallbackMode: true,
        });
      }
    );
  });
});

describe('indexedDbWarningBindings', () => {
  it('reports a blocked database and a real unexpected close once per recovery', () => {
    const events = new Map<string, () => void>();
    const recordNotice = vi.fn();
    let usingMemory = true;
    attachIndexedDbWarningBindings(
      { on: (event, handler) => events.set(event, handler) },
      () => usingMemory,
      new Set(),
      recordNotice
    );
    events.get('close')!();
    events.get('blocked')!();
    events.get('blocked')!();
    expect(recordNotice.mock.calls.map(([operation]) => operation)).toEqual(['indexeddb_blocked']);
    usingMemory = false;
    events.get('close')!();
    events.get('close')!();
    expect(recordNotice.mock.calls.map(([operation]) => operation)).toEqual([
      'indexeddb_blocked',
      'indexeddb_unexpected_close',
    ]);
  });
});
