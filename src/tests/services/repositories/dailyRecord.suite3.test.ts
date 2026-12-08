import { mergeRayenSyncHistory } from '@/services/repositories/conflictResolutionPolicy';
import {
  createDailyRecordReadResult,
  createGetDailyRecordQuery,
  createGetPreviousDayQuery,
} from '@/services/repositories/contracts/dailyRecordQueries';
import {
  buildInitializedDayRecord,
  preparePatientForCarryover,
} from '@/services/repositories/dailyRecordInitializationSupport';
import {
  createRecordDateTimestamp,
  ensureDailyRecordDateTimestamp,
  touchDailyRecordLastUpdated,
} from '@/services/repositories/dailyRecordMetadataDomainService';
import { prepareDailyRecordForPersistence } from '@/services/repositories/dailyRecordPersistencePreparation';
import {
  createLocalRuntimeReadCandidate,
  createLocalRuntimeReadResult,
  createNotFoundDailyRecordReadResult,
} from '@/services/repositories/dailyRecordReadResultController';
import { attemptRemoteGoldenPathRead } from '@/services/repositories/dailyRecordRemoteReadController';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { MAX_RAYEN_SYNC_HISTORY } from '@/types/domain/rayenSync';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import { describe, expect, it, vi } from 'vitest';

describe('dailyRecordInitializationSupport', () => {
  const buildPatient = (bedId: string, overrides: Partial<PatientData> = {}): PatientData => ({
    bedId,
    isBlocked: false,
    bedMode: 'Cama',
    hasCompanionCrib: false,
    patientName: 'Paciente',
    rut: '11.111.111-1',
    age: '40a',
    pathology: 'Diagnostico',
    specialty: Specialty.MEDICINA,
    status: PatientStatus.ESTABLE,
    admissionDate: '2026-02-19',
    hasWristband: false,
    devices: [],
    surgicalComplication: false,
    isUPC: false,
    ...overrides,
  });

  const buildRecord = (date: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: `${date}T08:00:00.000Z`,
      nurses: ['', ''],
      nursesDayShift: ['', ''],
      nursesNightShift: ['', ''],
      tensDayShift: ['', '', ''],
      tensNightShift: ['', '', ''],
      activeExtraBeds: [],
    }) as DailyRecord;

  describe('dailyRecordInitializationSupport', () => {
    it('copies manual and legacy specialties with their patients into the next census', () => {
      const previous = buildRecord('2026-09-23');
      const assignment = {
        schemaVersion: 3 as const,
        episodeId: 'episode-r1',
        decisionId: 'decision-r1',
        recordDate: '2026-09-23',
        source: 'manual_ai' as const,
        actorUid: 'synthetic-user',
        decidedAt: '2026-09-23T14:00:00.000Z',
      };
      previous.beds.R1 = buildPatient('R1', {
        clinicalEpisodeId: 'episode-r1',
        specialty: 'Cirugía',
        specialtyAssignment: assignment,
      });
      previous.beds.R2 = buildPatient('R2', {
        patientName: 'Paciente legado',
        clinicalEpisodeId: undefined,
        specialty: 'Med Interna',
      });

      const copied = buildInitializedDayRecord('2026-09-24', previous);
      expect(copied.beds.R1.specialty).toBe('Cirugía');
      expect(copied.beds.R1.specialtyAssignment).toEqual(assignment);
      expect(copied.beds.R2.specialty).toBe('Med Interna');
      expect(copied.beds.R2.specialtyAssignment).toBeUndefined();
    });

    it('prepares carryover patient by clearing CUDYR and inheriting night notes', () => {
      const source = buildPatient('R1', {
        patientName: 'Madre',
        handoffNoteNightShift: 'Nota noche madre',
        medicalHandoffNote: 'Resumen medico madre',
        medicalHandoffEntries: [
          {
            id: 'medical-entry-1',
            specialty: Specialty.MEDICINA,
            note: 'Control por medicina interna',
            originalNoteAt: '2026-03-07T07:00:00.000Z',
            updatedAt: '2026-03-08T09:15:00.000Z',
            currentStatus: 'updated_by_specialist',
            currentStatusDate: '2026-03-08',
          },
        ],
        medicalHandoffAudit: {
          originalNoteAt: '2026-03-07T07:00:00.000Z',
          lastSpecialistUpdateAt: '2026-03-08T09:15:00.000Z',
          currentStatus: 'updated_by_specialist',
          currentStatusDate: '2026-03-08',
        },
        cudyr: {
          changeClothes: 1,
          mobilization: 0,
          feeding: 0,
          elimination: 0,
          psychosocial: 0,
          surveillance: 0,
          vitalSigns: 0,
          fluidBalance: 0,
          oxygenTherapy: 0,
          airway: 0,
          proInterventions: 0,
          skinCare: 0,
          pharmacology: 0,
          invasiveElements: 0,
        },
        clinicalCrib: buildPatient('C1', {
          patientName: 'RN',
          handoffNoteNightShift: 'Nota noche cuna',
          medicalHandoffNote: 'Resumen medico cuna',
        }),
      });

      const carried = preparePatientForCarryover(source);

      expect(carried.cudyr).toBeUndefined();
      expect(carried.handoffNoteDayShift).toBe('Nota noche madre');
      expect(carried.handoffNoteNightShift).toBe('Nota noche madre');
      expect(carried.medicalHandoffNote).toBe('Resumen medico madre');
      expect(carried.medicalHandoffEntries?.[0]?.note).toBe('Control por medicina interna');
      expect(carried.medicalHandoffEntries?.[0]?.originalNoteAt).toBe('2026-03-07T07:00:00.000Z');
      expect(carried.medicalHandoffEntries?.[0]?.updatedAt).toBe('2026-03-08T09:15:00.000Z');
      expect(carried.medicalHandoffEntries?.[0]?.currentStatus).toBeUndefined();
      expect(carried.medicalHandoffEntries?.[0]?.currentStatusDate).toBeUndefined();
      expect(carried.medicalHandoffAudit?.originalNoteAt).toBe('2026-03-07T07:00:00.000Z');
      expect(carried.medicalHandoffAudit?.lastSpecialistUpdateAt).toBe('2026-03-08T09:15:00.000Z');
      expect(carried.medicalHandoffAudit?.currentStatus).toBeUndefined();
      expect(carried.medicalHandoffAudit?.currentStatusDate).toBeUndefined();
      expect(carried.clinicalCrib?.handoffNoteDayShift).toBe('Nota noche cuna');
      expect(carried.clinicalCrib?.handoffNoteNightShift).toBe('Nota noche cuna');
      expect(carried.clinicalCrib?.medicalHandoffNote).toBe('Resumen medico cuna');
    });

    it('builds a new day with vacant nurses and TENS', () => {
      const previous = buildRecord('2026-02-18');
      previous.nursesNightShift = ['N1', 'N2'];
      previous.handoffNightReceives = ['R1', 'R2'];
      previous.tensNightShift = ['T1', 'T2', 'T3'];
      previous.handoffNovedadesNightShift = 'Novedades noche';

      const result = buildInitializedDayRecord('2026-02-19', previous);

      expect(result.dateTimestamp).toBe(Date.parse('2026-02-19T05:00:00Z'));
      expect(result.nursesDayShift).toEqual(['', '']);
      expect(result.tensDayShift).toEqual(['', '', '']);
      expect(result.handoffNovedadesDayShift).toBe('Novedades noche');
    });

    it('builds copied days without historical Rayen clinical values', () => {
      const previous = buildRecord('2026-02-18');
      previous.beds.R1 = buildPatient('R1', {
        devices: ['CVC'],
        deviceDetails: { CVC: { installationDate: '2026-02-17' } },
        evaluationScores: { braden: { total: 17 } } as never,
        vitalSigns: { recordedDate: '2026-02-18', systolic: 118 } as never,
        clinicalSyncCheckpoint: {
          version: 2,
          fingerprintVersion: 1,
          sources: {},
        },
      });

      const result = buildInitializedDayRecord('2026-02-19', previous);

      expect(result.beds.R1.devices).toEqual([]);
      expect(result.beds.R1.deviceDetails).toBeUndefined();
      expect(result.beds.R1.evaluationScores).toBeUndefined();
      expect(result.beds.R1.vitalSigns).toBeUndefined();
      expect(result.beds.R1.clinicalSyncCheckpoint).toBeUndefined();
      expect(result.beds.R1.patientName).toBe('Paciente');
      expect(result.beds.R1.admissionDate).toBe('2026-02-19');
    });

    it('carries occupied historical and operational locations and leaves retired empty beds behind', () => {
      const previous = buildRecord('2026-02-18');
      previous.activeExtraBeds = ['E1', 'E2', 'CMA_R1', 'BOX1', 'BOX2'];
      previous.beds.E1 = buildPatient('E1');
      previous.beds.CMA_R1 = buildPatient('CMA_R1');
      previous.beds.BOX1 = buildPatient('BOX1');

      const result = buildInitializedDayRecord('2026-02-19', previous);

      expect(result.activeExtraBeds.sort()).toEqual(['BOX1', 'CMA_R1', 'E1']);
      expect(result.beds.E1.patientName).toBe('Paciente');
      expect(previous.activeExtraBeds).toContain('E2');
      expect(result.beds.BOX1.patientName).toBe('Paciente');
      expect(result.beds.BOX2.patientName).toBe('');
    });

    // The source is the server's day as read (not prepared): a day still listing a patient beside
    // that same episode's discharge must not carry the discharged patient into the next census.
    it.each([
      ['the same episode', 'episode-r4', ''],
      ['another episode', 'episode-r4-previous', 'Paciente'],
    ])('copies a bed beside a discharge of %s accordingly', (_label, dischargedEpisode, kept) => {
      const previous = buildRecord('2026-09-23');
      previous.beds.R4 = buildPatient('R4', { clinicalEpisodeId: 'episode-r4' });
      previous.discharges = [
        {
          id: 'discharge-r4',
          bedId: 'R4',
          bedName: 'R4',
          bedType: 'Cama',
          patientName: 'Paciente',
          rut: '11.111.111-1',
          diagnosis: 'Diagnostico',
          time: '10:00',
          status: 'Vivo',
          clinicalEpisodeId: dischargedEpisode,
        },
      ];

      const copied = buildInitializedDayRecord('2026-09-24', previous);

      expect(copied.beds.R4.patientName).toBe(kept);
      expect(previous.beds.R4.patientName).toBe('Paciente');
    });
  });
});

describe('dailyRecordMetadataDomainService', () => {
  describe('dailyRecordMetadataDomainService', () => {
    it('creates and assigns date timestamps from canonical dates', () => {
      const record = { date: '2026-02-19' } as DailyRecord;

      ensureDailyRecordDateTimestamp(record);

      expect(createRecordDateTimestamp('2026-02-19')).toBe(Date.parse('2026-02-19T05:00:00Z'));
      expect(record.dateTimestamp).toBe(Date.parse('2026-02-19T05:00:00Z'));
    });

    it.each([
      ['2026-01-12', '2026-01-12T05:00:00Z'],
      ['2026-07-15', '2026-07-15T06:00:00Z'],
      ['2026-04-05', '2026-04-05T06:00:00Z'],
      ['2026-09-06', '2026-09-06T05:00:00Z'],
    ])('anchors %s at Pacific/Easter midnight through both DST transitions', (date, expected) => {
      expect(createRecordDateTimestamp(date)).toBe(Date.parse(expected));
    });

    it.each(['2026-02-30', 'invalid', '2026-02-19T00:00:00'])(
      'rejects invalid record date %s',
      date => {
        expect(createRecordDateTimestamp(date)).toBeNaN();
      }
    );

    it.each(['2026-02-19T00:00:00.000Z', '2026-02-19T03:00:00.000Z', '2026-02-19T05:00:00.000Z'])(
      'preserves a valid persisted timestamp %s independent of device midnight',
      iso => {
        const record = {
          date: '2026-02-19',
          dateTimestamp: Date.parse(iso),
        } as DailyRecord;

        ensureDailyRecordDateTimestamp(record);

        expect(record.dateTimestamp).toBe(Date.parse(iso));
      }
    );

    it.each([NaN, Infinity, 9000000000000000, Date.parse('2026-02-18T00:00:00Z')])(
      'repairs invalid or unrelated timestamps %s',
      dateTimestamp => {
        const record = { date: '2026-02-19', dateTimestamp } as DailyRecord;
        ensureDailyRecordDateTimestamp(record);
        expect(record.dateTimestamp).toBe(Date.parse('2026-02-19T05:00:00Z'));
      }
    );

    it('touches lastUpdated with a fresh iso timestamp', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-02T14:15:16.000Z'));
      const record = { lastUpdated: '' } as DailyRecord;

      touchDailyRecordLastUpdated(record);

      expect(record.lastUpdated).toBe('2026-03-02T14:15:16.000Z');
      vi.useRealTimers();
    });
  });
});

describe('dailyRecordPersistencePreparation', () => {
  const makeRecord = (): DailyRecord =>
    asStoredDailyRecordShape({
      date: '2026-02-18',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Egresado',
          rut: '33.333.333-3',
          pathology: 'Diagnostico cache antiguo',
          admissionDate: '2026-02-10',
          status: 'Estable',
          bedMode: 'Cama',
          hasCompanionCrib: false,
        },
      },
      discharges: [
        {
          id: 'discharge-1',
          bedId: 'R1',
          patientName: 'Paciente Egresado',
          rut: '33.333.333-3',
          admissionDate: '2026-02-10',
          status: 'Vivo',
          movementDate: '2026-02-18',
        },
      ],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-02-18T10:05:00.000Z',
    });

  describe('prepareDailyRecordForPersistence', () => {
    it('repairs stale active bed data when a matching discharge already exists', () => {
      const prepared = prepareDailyRecordForPersistence(makeRecord(), '2026-02-18');

      expect(prepared.discharges).toHaveLength(1);
      expect(prepared.beds.R1.patientName).toBe('');
      expect(prepared.beds.R1.rut).toBe('');
      expect(prepared.beds.R1.status).not.toBe('Estable');
    });

    it('backfills clinicalEpisodeId for active patients before persistence', () => {
      const record = makeRecord();
      record.discharges = [];

      const prepared = prepareDailyRecordForPersistence(record, '2026-02-18');

      expect(prepared.beds.R1.clinicalEpisodeId).toMatch(/^legacy_ep_/);
    });
  });
});

describe('dailyRecordQueries', () => {
  const createMockRecord = (date: string): DailyRecord => ({
    date,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: `${date}T00:00:00.000Z`,
    nurses: [],
    nursesDayShift: [],
    nursesNightShift: [],
    tensDayShift: [],
    tensNightShift: [],
    activeExtraBeds: [],
  });

  describe('dailyRecordQueries contracts', () => {
    it('validates ISO date for getForDate query', () => {
      expect(() => createGetDailyRecordQuery('2026-02-19')).not.toThrow();
      expect(() => createGetDailyRecordQuery('19-02-2026')).toThrow(/Invalid date format/);
    });

    it('validates ISO date for getPreviousDay query', () => {
      expect(() => createGetPreviousDayQuery('2026-02-19')).not.toThrow();
      expect(() => createGetPreviousDayQuery('2026/02/19')).toThrow(/Invalid date format/);
    });

    it('fails read result when record date mismatches query date', () => {
      const record = createMockRecord('2026-02-18');
      expect(() => createDailyRecordReadResult('2026-02-19', record, 'indexeddb')).toThrow(
        /date mismatch/
      );
    });

    it('creates read result when record and query date match', () => {
      const record = createMockRecord('2026-02-19');
      const result = createDailyRecordReadResult('2026-02-19', record, 'firestore', {
        compatibilityTier: 'current_firestore',
        compatibilityIntensity: 'normalized_only',
        migrationRulesApplied: ['schema_defaults_applied'],
      });
      expect(result.source).toBe('firestore');
      expect(result.record?.date).toBe('2026-02-19');
      expect(result.compatibilityTier).toBe('current_firestore');
      expect(result.compatibilityIntensity).toBe('normalized_only');
      expect(result.migrationRulesApplied).toContain('schema_defaults_applied');
    });
  });
});

describe('dailyRecordRayenSyncHistoryPolicy', () => {
  const event = (
    id: string,
    startedAt: string,
    status: RayenSyncEvent['status']
  ): RayenSyncEvent => ({
    id,
    startedAt,
    by: 'Operador',
    status,
  });

  describe('dailyRecordRayenSyncHistoryPolicy', () => {
    it('preserves concurrent events, updates matching ids and keeps the daily bound', () => {
      const current = [
        event('shared', '2026-07-14T10:00:00.000Z', 'applied'),
        event('remote', '2026-07-14T09:00:00.000Z', 'complete'),
      ];
      const incoming = [
        event('shared', '2026-07-14T10:00:00.000Z', 'complete'),
        event('local', '2026-07-14T11:00:00.000Z', 'complete'),
      ];

      const merged = mergeRayenSyncHistory(current, incoming);

      expect(merged.map(item => item.id)).toEqual(['local', 'shared', 'remote']);
      expect(merged.find(item => item.id === 'shared')?.status).toBe('complete');
      expect(merged.map(item => item.startedAt)).toEqual(
        merged
          .map(item => item.startedAt)
          .sort()
          .reverse()
      );

      const bounded = mergeRayenSyncHistory(
        [],
        Array.from({ length: 25 }, (_, index) =>
          event(
            `run-${index}`,
            `2026-07-14T11:${String(index).padStart(2, '0')}:00.000Z`,
            'complete'
          )
        )
      );
      expect(bounded).toHaveLength(MAX_RAYEN_SYNC_HISTORY);
    });
  });
});

describe('dailyRecordReadResultController', () => {
  const buildRecord = (date: string, lastUpdated: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated,
      nurses: [],
      nursesDayShift: [],
      nursesNightShift: [],
      tensDayShift: [],
      tensNightShift: [],
      activeExtraBeds: [],
      handoffDayChecklist: {},
      handoffNightChecklist: {},
      handoffNightReceives: [],
      handoffNovedadesDayShift: '',
      handoffNovedadesNightShift: '',
      medicalHandoffNovedades: '',
      schemaVersion: 1,
    }) as DailyRecord;

  describe('dailyRecordReadResultController', () => {
    it('creates a local runtime read result from a migrated candidate', () => {
      const record = buildRecord('2026-04-15', '2026-04-15T12:00:00.000Z');
      const candidate = createLocalRuntimeReadCandidate(record.date, record);

      const result = createLocalRuntimeReadResult(record.date, candidate, 'indexeddb');

      expect(result.source).toBe('indexeddb');
      expect(result.record?.date).toBe('2026-04-15');
      expect(result.compatibilityTier).toBe('local_runtime');
    });

    it('creates explicit not-found results for missing previous-day lookups', () => {
      const result = createNotFoundDailyRecordReadResult('2026-04-15', 'missing');

      expect(result.source).toBe('not_found');
      expect(result.record).toBeNull();
      expect(result.consistencyState).toBe('missing');
    });
  });
});

describe('dailyRecordRemoteReadController', () => {
  const buildRecord = (date: string, lastUpdated: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated,
      nurses: [],
      nursesDayShift: [],
      nursesNightShift: [],
      tensDayShift: [],
      tensNightShift: [],
      activeExtraBeds: [],
      handoffDayChecklist: {},
      handoffNightChecklist: {},
      handoffNightReceives: [],
      handoffNovedadesDayShift: '',
      handoffNovedadesNightShift: '',
      medicalHandoffNovedades: '',
      schemaVersion: 1,
    }) as DailyRecord;

  describe('dailyRecordRemoteReadController', () => {
    it('returns a recoverable local result when the remote loader fails', async () => {
      const local = buildRecord('2026-03-19', '2026-03-19T08:00:00.000Z');
      const onRemoteFetchFailure = vi.fn();

      const result = await attemptRemoteGoldenPathRead({
        date: '2026-03-19',
        localCandidate: createLocalRuntimeReadCandidate('2026-03-19', local),
        loadRemoteRecordWithFallback: vi.fn().mockRejectedValue(new Error('remote down')),
        onRemoteFetchFailure,
      });

      expect(result.source).toBe('indexeddb');
      expect(result.record?.lastUpdated).toBe(local.lastUpdated);
      expect(result.retryability).toBe('automatic_retry');
      expect(onRemoteFetchFailure).toHaveBeenCalledWith(expect.any(Error), '2026-03-19');
    });
  });
});
