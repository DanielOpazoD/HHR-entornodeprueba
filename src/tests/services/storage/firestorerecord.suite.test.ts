import { capturePatchBaseContext } from '@/services/storage/sync/dailyRecordPatchBase';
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
import {
  buildPatchRebase,
  foldWriteIntoOutbox,
} from '@/services/storage/sync/dexieDailyRecordOutbox';
import { plainDayFieldReplayPaths } from '@/services/storage/sync/plainDayFieldReplay';
import { resolveSyncDomainRetryProfile } from '@/services/storage/sync/syncDomainPolicy';
import { UNKNOWN_SERVER_VERSION } from '@/services/storage/sync/syncTaskContractPolicy';
import type { SyncTask } from '@/services/storage/syncQueueTypes';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { applyPatches } from '@/utils/patchUtils';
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

it('keeps a crib note independently and ignores a hydrated bed with only its default document type', () => {
  const context = capturePatchBaseContext(
    asStoredDailyRecordShape({
      beds: { R1: { documentType: 'RUT', clinicalCrib: { medicalHandoffNote: 'Nota sintética' } } },
    })
  );
  expect(context['beds.R1.clinicalCrib.medicalHandoffNote']).toBe('Nota sintética');
  expect(context).not.toHaveProperty(['beds.R1.documentType']);
});

describe('foldVacatedBedHeldEdits', () => {
  /**
   * A write folded into the day's task that empties a bed (a discharge or transfer) strips any
   * unsent diagnosis written for the patient who leaves (ID-05) without fabricating `:detached:`
   * conflicts while preserving the original base version; a RUT correction keeps it in the day task.
   */
  const date = '2026-11-16';
  const stored = (): DailyRecord =>
    DataFactory.createMockDailyRecord(date, {
      lastUpdated: '2026-11-16T12:00:00.000Z',
      beds: {
        R4: DataFactory.createMockPatient('R4', {
          patientName: 'PACIENTE SINTETICO A',
          rut: '11111111-1',
          clinicalEpisodeId: 'episode-a',
          pathology: 'B4',
        }),
      },
    });
  const heldDiagnosis = (record: DailyRecord): SyncTask =>
    ({
      id: 7,
      opId: `UPDATE_DAILY_RECORD:daily:${date}`,
      type: 'UPDATE_DAILY_RECORD',
      key: `daily:${date}`,
      ownerKey: 'user:synthetic-B',
      status: 'PENDING',
      payload: record,
      patchBaseValues: { 'beds.R4.pathology': '' },
      syncContract: {
        mutationId: 'm-diagnosis',
        expectedVersion: '2026-11-16T11:00:00.000Z',
        changedPaths: ['beds.R4.pathology'],
      },
    }) as unknown as SyncTask;

  const fold = (patch: DailyRecordPatch) => {
    const day = stored();
    const existing = heldDiagnosis(day);
    const patchWrite = { baseRecord: day, patch, prepare: applyPatches };
    return foldWriteIntoOutbox({
      task: {
        ...existing,
        id: undefined,
        payload: applyPatches(day, patch),
        syncContract: { mutationId: 'm-write', changedPaths: Object.keys(patch) },
      } as SyncTask,
      existing,
      stored: day,
      unresolved: [existing],
      rebase: buildPatchRebase(patchWrite),
      patchWrite,
    });
  };

  describe('a write folded into the day task holding an unsent diagnosis', () => {
    it('that empties the bed strips the stale diagnosis and keeps the pre-edit base', () => {
      const empty = DataFactory.createMockPatient('R4', {
        patientName: '',
        rut: '',
        clinicalEpisodeId: '',
      });
      const task = fold({ 'beds.R4': empty, discharges: [] } as DailyRecordPatch);

      expect(task.syncContract?.changedPaths).not.toContain('beds.R4.pathology');
      // Its version stays the held write's; its base for the bed is not the unsent text.
      expect(task.syncContract?.expectedVersion).toBe('2026-11-16T11:00:00.000Z');
      expect((task.patchBaseValues?.['beds.R4'] as { pathology?: string }).pathology).toBe('');
    });

    it('that corrects the RUT of the same patient keeps the diagnosis in the day task', () => {
      const task = fold({ 'beds.R4.rut': '12345678-5' } as DailyRecordPatch);

      expect(task.syncContract?.changedPaths).toEqual(
        expect.arrayContaining(['beds.R4.pathology', 'beds.R4.rut'])
      );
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

describe('plainDayFieldReplay', () => {
  /** A queued day write of `changes`, each with its captured base, from a known server version. */
  const dayTask = (
    changes: Record<string, unknown>,
    overrides: Partial<SyncTask> = {}
  ): SyncTask => ({
    opId: 'synthetic-op',
    type: 'UPDATE_DAILY_RECORD',
    payload: {},
    timestamp: 0,
    retryCount: 0,
    status: 'PENDING',
    patchBaseValues: changes,
    syncContract: {
      expectedVersion: '2026-11-15T12:00:00.000Z',
      changedPaths: Object.keys(changes),
    },
    ...overrides,
  });

  describe('which queued day writes resend through the per-field check', () => {
    it('takes plain day fields that carry their base and a known version', () => {
      expect(
        plainDayFieldReplayPaths(
          dayTask({ handoffNovedadesDayShift: 'BASE', activeExtraBeds: [], dateTimestamp: 1 })
        )
      ).toEqual(['handoffNovedadesDayShift', 'activeExtraBeds', 'dateTimestamp']);
    });

    // A bed may hold another patient or episode by now (ID-01): never accepted by value.
    it.each([
      ['a bed field', { 'beds.R1.age': '40' }],
      [
        'a bed field next to a plain one',
        { 'beds.R1.pathology': 'BASE', handoffNovedadesDayShift: '' },
      ],
      ['a whole bed', { 'beds.R1': {} }],
      ['a bed type override', { 'bedTypeOverrides.R1': 'UTI' }],
      ['staffing', { nursesDayShift: ['ENFERMERA BASE', ''] }],
      ['a movement list', { discharges: [] }],
      ['an entry of a movement list', { 'transfers.0': {} }],
      ['the CMA list', { cma: [] }],
    ])('keeps %s on its own version check', (_label, changes) => {
      expect(plainDayFieldReplayPaths(dayTask(changes))).toBeUndefined();
    });

    it('keeps the old route without a base for every field or a known version', () => {
      expect(
        plainDayFieldReplayPaths(
          dayTask(
            { handoffNovedadesDayShift: 'BASE' },
            { patchBaseValues: {}, syncContract: { changedPaths: ['handoffNovedadesDayShift'] } }
          )
        )
      ).toBeUndefined();
      for (const expectedVersion of [undefined, UNKNOWN_SERVER_VERSION, 'not a date'])
        expect(
          plainDayFieldReplayPaths(
            dayTask(
              { handoffNovedadesDayShift: 'BASE' },
              {
                syncContract: { expectedVersion, changedPaths: ['handoffNovedadesDayShift'] },
              }
            )
          )
        ).toBeUndefined();
      expect(plainDayFieldReplayPaths(dayTask({ '*': null }))).toBeUndefined();
      expect(
        plainDayFieldReplayPaths(
          dayTask({ handoffNovedadesDayShift: 'BASE' }, { nursingHandoffRecovery: true })
        )
      ).toBeUndefined();
    });
  });
});

describe('syncDomainPolicy', () => {
  describe('syncDomainPolicy', () => {
    it('assigns stricter retry budget to metadata-only tasks', () => {
      const metadataProfile = resolveSyncDomainRetryProfile(['metadata']);
      const clinicalProfile = resolveSyncDomainRetryProfile(['clinical']);

      expect(metadataProfile.id).toBe('metadata_remote_priority');
      expect(metadataProfile.retryBudget).toBeLessThan(clinicalProfile.retryBudget);
      expect(metadataProfile.delayMultiplier).toBeGreaterThan(clinicalProfile.delayMultiplier);
    });

    it('assigns movement and handoff retry profiles by clinical intent', () => {
      expect(resolveSyncDomainRetryProfile(['movements'])).toMatchObject({
        id: 'movements_priority',
        retryBudget: 4,
        delayMultiplier: 1.2,
      });
      expect(resolveSyncDomainRetryProfile(['staffing', 'handoff'])).toMatchObject({
        id: 'staffing_handoff_priority',
        retryBudget: 4,
        delayMultiplier: 1.35,
      });
      expect(resolveSyncDomainRetryProfile(undefined)).toMatchObject({
        id: 'default_domain_retry',
      });
    });
  });
});
