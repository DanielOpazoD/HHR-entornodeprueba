import { CUDYR_SCORE_FIELDS } from '@/domain/cudyr/cudyrCompletion';
import { mergeRayenSyncHistory } from '@/services/repositories/conflictResolutionPolicy';
import {
  createPartialUpdateDailyRecordCommand,
  createSaveDailyRecordCommand,
} from '@/services/repositories/contracts/dailyRecordCommands';
import type { PartialUpdateDailyRecordOptions } from '@/services/repositories/contracts/dailyRecordCommands';
import {
  assertDailyRecordDate,
  createDailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import {
  buildClinicalBedsFromPreviousRecord,
  buildEmptyClinicalBeds,
  isClinicalEventsOnlyDailyRecordPatch,
  preparePatientForCarryover,
} from '@/services/repositories/dailyRecordClinicalDomainService';
import { evaluateDailyRecordConflictPostMergeInvariants } from '@/services/repositories/dailyRecordConflictPostMergeInvariantChecker';
import {
  buildGuardedDailyRecordPatchPolicy,
  buildGuardedDailyRecordRemoteWriteOptions,
} from '@/services/repositories/dailyRecordGuardedCommandPolicy';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import {
  createRecordDateTimestamp,
  ensureDailyRecordDateTimestamp,
  touchDailyRecordLastUpdated,
} from '@/services/repositories/dailyRecordMetadataDomainService';
import { prepareDailyRecordForPersistence } from '@/services/repositories/dailyRecordPersistencePreparation';
import {
  createLocalRuntimeReadResult,
  createNotFoundDailyRecordReadResult,
} from '@/services/repositories/dailyRecordReadResultController';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { buildDailyRecordSyncContract } from '@/services/storage/sync/syncTaskContractPolicy';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { CudyrScore } from '@/types/domain/cudyr';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { MAX_RAYEN_SYNC_HISTORY } from '@/types/domain/rayenSync';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import { describe, expect, it, vi } from 'vitest';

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

describe('dailyRecordClinicalDomainService', () => {
  it('carries the final night note to the next day, including a deliberate clear', () => {
    const patient = buildPatient('R1', {
      handoffNote: 'Nota antigua',
      handoffNoteDayShift: 'Nota de día',
    });
    const fromNight = preparePatientForCarryover({
      ...patient,
      handoffNoteNightShift: 'Cierre nocturno',
    });
    expect(fromNight.handoffNoteDayShift).toBe('Cierre nocturno');
    expect(fromNight.handoffNoteNightShift).toBe('Cierre nocturno');
    const cleared = preparePatientForCarryover({ ...patient, handoffNoteNightShift: '' });
    expect(cleared.handoffNoteDayShift).toBe('');
    expect(cleared.handoffNoteNightShift).toBe('');
    expect(preparePatientForCarryover(patient).handoffNoteDayShift).toBe('Nota antigua');
  });

  it.each(['confirmed_current', 'updated_by_specialist'] as const)(
    'prepares carryover patient by clearing CUDYR, inheriting night notes and resetting %s status',
    currentStatus => {
      const source = buildPatient('R1', {
        patientName: 'Madre',
        handoffNoteNightShift: 'Nota noche madre',
        medicalHandoffNote: 'Evolucion medica madre',
        medicalHandoffEntries: [
          {
            id: 'entry-1',
            specialty: Specialty.MEDICINA,
            note: 'Paciente estable',
            originalNoteAt: '2026-03-07T07:00:00.000Z',
            originalNoteBy: {
              uid: 'doctor-legacy',
              displayName: 'Dr. Base',
              email: 'base@hospital.cl',
            },
            updatedAt: '2026-03-08T09:15:00.000Z',
            updatedBy: {
              uid: 'doctor-1',
              displayName: 'Dra. Guardia',
              email: 'doctora@hospital.cl',
            },
            currentStatus,
            currentStatusDate: '2026-03-08',
            currentStatusAt: '2026-03-08T09:20:00.000Z',
            currentStatusBy: {
              uid: 'doctor-2',
              displayName: 'Dr. Confirmador',
              email: 'confirmador@hospital.cl',
            },
          },
        ],
        medicalHandoffAudit: {
          originalNoteAt: '2026-03-07T07:00:00.000Z',
          originalNoteBy: {
            uid: 'doctor-legacy',
            displayName: 'Dr. Base',
            email: 'base@hospital.cl',
          },
          lastSpecialistUpdateAt: '2026-03-08T09:15:00.000Z',
          lastSpecialistUpdateBy: {
            uid: 'doctor-1',
            displayName: 'Dra. Guardia',
            email: 'doctora@hospital.cl',
          },
          lastSpecialistUpdateSpecialty: Specialty.MEDICINA,
          currentStatus,
          currentStatusDate: '2026-03-08',
          currentStatusAt: '2026-03-08T09:20:00.000Z',
          currentStatusBy: {
            uid: 'doctor-2',
            displayName: 'Dr. Confirmador',
            email: 'confirmador@hospital.cl',
          },
          currentStatusSpecialty: Specialty.MEDICINA,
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
          medicalHandoffNote: 'Evolucion medica cuna',
        }),
      });

      const carried = preparePatientForCarryover(source);

      expect(carried.cudyr).toBeUndefined();
      expect(carried.handoffNoteDayShift).toBe('Nota noche madre');
      expect(carried.handoffNoteNightShift).toBe('Nota noche madre');
      expect(carried.medicalHandoffNote).toBe('Evolucion medica madre');
      expect(carried.medicalHandoffEntries?.[0]?.note).toBe('Paciente estable');
      expect(carried.medicalHandoffEntries?.[0]?.originalNoteAt).toBe('2026-03-07T07:00:00.000Z');
      expect(carried.medicalHandoffEntries?.[0]?.originalNoteBy?.displayName).toBe('Dr. Base');
      expect(carried.medicalHandoffEntries?.[0]?.updatedAt).toBe('2026-03-08T09:15:00.000Z');
      expect(carried.medicalHandoffEntries?.[0]?.currentStatus).toBeUndefined();
      expect(carried.medicalHandoffEntries?.[0]?.currentStatusDate).toBeUndefined();
      expect(carried.medicalHandoffAudit?.originalNoteAt).toBe('2026-03-07T07:00:00.000Z');
      expect(carried.medicalHandoffAudit?.originalNoteBy?.displayName).toBe('Dr. Base');
      expect(carried.medicalHandoffAudit?.lastSpecialistUpdateAt).toBe('2026-03-08T09:15:00.000Z');
      expect(carried.medicalHandoffAudit?.currentStatus).toBeUndefined();
      expect(carried.medicalHandoffAudit?.currentStatusDate).toBeUndefined();
      expect(carried.medicalHandoffEntries).not.toBe(source.medicalHandoffEntries);
      expect(carried.clinicalCrib?.handoffNoteDayShift).toBe('Nota noche cuna');
      expect(carried.clinicalCrib?.handoffNoteNightShift).toBe('Nota noche cuna');
      expect(carried.clinicalCrib?.medicalHandoffNote).toBe('Evolucion medica cuna');
    }
  );

  it('sanitizes malformed legacy patient data during carryover', () => {
    const source = {
      ...buildPatient('R1'),
      patientName: 'Paciente Legacy',
      status: 'ESTADO_INVALIDO',
      devices: [null, 'CVC'],
      clinicalEvents: [null],
    } as unknown as PatientData;

    const carried = preparePatientForCarryover(source);

    expect(carried.patientName).toBe('Paciente Legacy');
    expect(carried.devices).toEqual([]);
    expect(carried.clinicalEvents).toEqual([]);
    expect(carried.bedId).toBe('R1');
  });

  it('does not carry Rayen-owned clinical values into the next census day', () => {
    const rayenClinicalValues = {
      devices: ['CVC'],
      deviceDetails: { CVC: { installationDate: '2026-03-07' } },
      deviceInstanceHistory: [
        {
          id: 'device-1',
          type: 'CVC',
          installationDate: '2026-03-07',
          status: 'Active',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      evaluationScores: { braden: { total: 17 } },
      vitalSigns: { recordedDate: '2026-03-08', systolic: 118 },
      vitalSignsHistory: [{ recordedDate: '2026-03-08', systolic: 118 }],
      clinicalSyncCheckpoint: { version: 2, fingerprintVersion: 1, sources: {} },
    } as unknown as Partial<PatientData>;
    const source = buildPatient('R1', {
      ...rayenClinicalValues,
      cie10Code: 'A09',
      handoffNoteNightShift: 'Nota clínica manual',
      clinicalCrib: buildPatient('C1', {
        ...rayenClinicalValues,
        patientName: 'RN clínico',
        cie10Code: 'P07',
        handoffNoteNightShift: 'Nota manual cuna',
      }),
    });

    const carried = preparePatientForCarryover(source);

    expect(carried.devices).toEqual([]);
    expect(carried.deviceDetails).toBeUndefined();
    expect(carried.deviceInstanceHistory).toBeUndefined();
    expect(carried.evaluationScores).toBeUndefined();
    expect(carried.vitalSigns).toBeUndefined();
    expect(carried.vitalSignsHistory).toBeUndefined();
    expect(carried.clinicalSyncCheckpoint).toBeUndefined();
    expect(carried.cie10Code).toBe('A09');
    expect(carried.handoffNoteDayShift).toBe('Nota clínica manual');

    expect(carried.clinicalCrib?.devices).toEqual([]);
    expect(carried.clinicalCrib?.deviceDetails).toBeUndefined();
    expect(carried.clinicalCrib?.deviceInstanceHistory).toBeUndefined();
    expect(carried.clinicalCrib?.evaluationScores).toBeUndefined();
    expect(carried.clinicalCrib?.vitalSigns).toBeUndefined();
    expect(carried.clinicalCrib?.vitalSignsHistory).toBeUndefined();
    expect(carried.clinicalCrib?.clinicalSyncCheckpoint).toBeUndefined();
    expect(carried.clinicalCrib?.cie10Code).toBe('P07');
    expect(carried.clinicalCrib?.handoffNoteDayShift).toBe('Nota manual cuna');
  });

  it('clears UPC during carryover when the target bed is not UPC-eligible', () => {
    const source = buildPatient('R1', {
      patientName: 'Paciente UPC',
      isUPC: true,
    });

    const carried = preparePatientForCarryover(source, 'H1C1');

    expect(carried.bedId).toBe('H1C1');
    expect(carried.isUPC).toBe(false);
  });

  it('preserves the HHR specialty when carrying a patient into the next census day', () => {
    const source = buildPatient('R1', {
      specialty: Specialty.CIRUGIA,
      treatingPhysicianId: 'rayen-1',
      treatingPhysicianName: 'Médico tratante',
      dismissedTreatingPhysician: {
        episodeId: 'E1',
        practitionerId: 'previous-physician',
        name: 'Médico anterior',
      },
    });

    const carried = preparePatientForCarryover(source);

    expect(carried.specialty).toBe(Specialty.CIRUGIA);
    expect(carried.treatingPhysicianId).toBe('rayen-1');
    expect(carried.treatingPhysicianName).toBe('Médico tratante');
    expect(carried.dismissedTreatingPhysician).toEqual({
      episodeId: 'E1',
      practitionerId: 'previous-physician',
      name: 'Médico anterior',
    });
  });

  it('does not carry residual patient identity without admission date into a new day', () => {
    const previousRecord = {
      date: '2026-04-28',
      beds: {
        R1: buildPatient('R1', {
          patientName: 'Paciente fantasma',
          rut: '12.345.678-5',
          pathology: 'Diagnostico residual',
          admissionDate: '',
        }),
      },
    } as never;

    const beds = buildClinicalBedsFromPreviousRecord(buildEmptyClinicalBeds(), previousRecord);

    expect(beds.R1.patientName).toBe('');
    expect(beds.R1.rut).toBe('');
    expect(beds.R1.pathology).toBe('');
    expect(beds.R1.admissionDate).toBe('');
  });

  it('treats only one bed clinical events as a clinical-events-only patch', () => {
    const events = [] as never;
    expect(isClinicalEventsOnlyDailyRecordPatch({ 'beds.R1.clinicalEvents': events })).toBe(true);
    expect(
      isClinicalEventsOnlyDailyRecordPatch({
        'beds.R1.clinicalCrib.clinicalEvents': events,
        dateTimestamp: 1,
      } as DailyRecordPatch)
    ).toBe(true);
    // The retired medical handoff no longer has a write path of its own.
    expect(
      isClinicalEventsOnlyDailyRecordPatch({ 'beds.R1.medicalHandoffNote': 'Nota' } as never)
    ).toBe(false);
    expect(
      isClinicalEventsOnlyDailyRecordPatch({
        'beds.R1.clinicalEvents': events,
        'beds.R2.clinicalEvents': events,
      })
    ).toBe(false);
  });
});

describe('dailyRecordCommands', () => {
  const makeRecord = (date: string): DailyRecord =>
    ({
      date,
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-02-19T00:00:00.000Z',
      nurses: [],
      activeExtraBeds: [],
    }) as DailyRecord;

  describe('dailyRecordCommands contracts', () => {
    it('creates save command for valid record', () => {
      const command = createSaveDailyRecordCommand(
        makeRecord('2026-02-19'),
        '2026-02-19T00:00:00.000Z'
      );
      expect(command.date).toBe('2026-02-19');
      expect(command.record.date).toBe('2026-02-19');
      expect(command.contexts).toEqual([
        'clinical',
        'staffing',
        'movements',
        'handoff',
        'metadata',
      ]);
    });

    it('rejects save command with invalid date', () => {
      expect(() => createSaveDailyRecordCommand(makeRecord('19-02-2026'))).toThrow(
        /Invalid date format/
      );
    });

    it('creates partial update command for valid input', () => {
      const command = createPartialUpdateDailyRecordCommand('2026-02-19', {
        'beds.R1.pathology': 'DX',
      });
      expect(command.date).toBe('2026-02-19');
      expect(command.patch['beds.R1.pathology']).toBe('DX');
      expect(command.contexts).toEqual(['clinical']);
    });

    it('keeps handoff and staffing edits in the same contexts as their conflict checks', () => {
      const command = createPartialUpdateDailyRecordCommand('2026-02-19', {
        'beds.R1.medicalHandoffNote': 'nota',
        'staffingDetailsV1.day': [],
        'beds.R1.age': '45',
      });
      expect(command.contexts).toEqual(['handoff', 'staffing', 'clinical']);
    });

    it('rejects partial update command when patch is empty', () => {
      expect(() => createPartialUpdateDailyRecordCommand('2026-02-19', {})).toThrow(
        /requires at least one patch field/
      );
    });
  });
});

describe('dailyRecordConflictPostMergeCudyrInvariantChecker', () => {
  const completeCudyr = (value = 1): CudyrScore =>
    Object.fromEntries(CUDYR_SCORE_FIELDS.map(field => [field, value])) as unknown as CudyrScore;

  const makeRecord = (lastUpdated: string): DailyRecord =>
    ({
      date: '2026-07-16',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      nurses: [],
      activeExtraBeds: [],
      lastUpdated,
    }) as DailyRecord;

  const makePatient = (
    patientName: string,
    extras: Partial<DailyRecord['beds'][string]> = {}
  ): DailyRecord['beds'][string] =>
    ({
      bedId: 'R1',
      patientName,
      rut: '1-1',
      admissionDate: '2026-07-15',
      ...extras,
    }) as DailyRecord['beds'][string];

  const evaluate = (remote: DailyRecord, resolved: DailyRecord) =>
    evaluateDailyRecordConflictPostMergeInvariants({
      remote,
      local: resolved,
      resolved,
      context: { date: '2026-07-16', phase: 'sync_publish' },
    });

  describe('dailyRecord CUDYR post-merge invariants', () => {
    it('blocks a delayed merge that makes a closed CUDYR population incomplete', () => {
      const remote = makeRecord('2026-07-17T01:05:00.000Z');
      remote.cudyrLocked = true;
      remote.cudyrShiftDate = '2026-07-16';
      remote.beds = { R1: makePatient('Paciente uno', { cudyr: completeCudyr() }) };
      const resolved = {
        ...remote,
        beds: { ...remote.beds, R2: makePatient('Paciente nuevo') },
      };

      const result = evaluate(remote, resolved);

      expect(result.status).toBe('blocked');
      expect(result.violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'cudyr_changed_after_remote_completion',
            path: 'cudyrLocked',
          }),
        ])
      );
    });

    it('blocks conflict resolution that replaces immutable CUDYR closure attribution', () => {
      const remote = makeRecord('2026-07-17T01:05:00.000Z');
      Object.assign(remote, {
        cudyrLocked: true,
        cudyrLockedAt: '2026-07-17T01:05:00.000Z',
        cudyrLockedBy: 'nurse-1',
        cudyrShiftDate: '2026-07-16',
        cudyrCompletedAt: '2026-07-17T01:05:00.000Z',
        cudyrCompletedBy: 'Enfermera Noche',
        beds: { R1: makePatient('Paciente uno', { cudyr: completeCudyr() }) },
      });
      const resolved = { ...remote, cudyrCompletedBy: 'Identidad atrasada' };

      const result = evaluate(remote, resolved);

      expect(result.status).toBe('blocked');
      expect(result.violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'cudyr_changed_after_remote_completion',
            path: 'cudyrCompletedBy',
          }),
        ])
      );
    });

    it('blocks a stale merge that introduces a lock before the merged CUDYR is complete', () => {
      const remote = makeRecord('2026-07-17T01:00:00.000Z');
      remote.beds = {
        R1: makePatient('Paciente pendiente', { cudyr: { changeClothes: 1 } as never }),
      };

      const result = evaluate(remote, { ...remote, cudyrLocked: true });

      expect(result.status).toBe('blocked');
      expect(result.violations).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: 'cudyrLocked' })])
      );
    });

    it('blocks a new complete lock attributed to a different shift date', () => {
      const remote = makeRecord('2026-07-17T01:00:00.000Z');
      remote.beds = { R1: makePatient('Paciente completo', { cudyr: completeCudyr() }) };
      const resolved = {
        ...remote,
        cudyrLocked: true,
        cudyrShiftDate: '2026-07-15',
        cudyrUpdatedAt: '2026-07-17T01:05:00.000Z',
        cudyrUpdatedBy: 'Enfermera Noche',
        cudyrUpdatedById: 'nurse-1',
      };

      expect(evaluate(remote, resolved)).toMatchObject({
        status: 'blocked',
        violations: expect.arrayContaining([expect.objectContaining({ path: 'cudyrLocked' })]),
      });
    });

    it('allows unrelated conflict recovery for an unchanged legacy manual incomplete lock', () => {
      const remote = makeRecord('2026-07-17T01:00:00.000Z');
      Object.assign(remote, {
        cudyrLocked: true,
        cudyrLockedAt: '2026-07-17T01:00:00.000Z',
        cudyrLockedBy: 'legacy-user',
        beds: {
          R1: makePatient('Paciente legado', { cudyr: { changeClothes: 1 } as never }),
        },
      });
      const resolved = { ...remote, handoffNovedadesNightShift: 'Cambio no relacionado' };

      const result = evaluate(remote, resolved);

      expect(result.status).toBe('ok');
      expect(result.record.cudyrLocked).toBe(true);
    });
  });
});

describe('dailyRecordGuardedRemoteWriteOptions', () => {
  const DATE = '2026-05-23';

  const buildOptions = (
    patch: DailyRecordPatch,
    options: PartialUpdateDailyRecordOptions,
    isReclassification = false
  ) => {
    const baseRecord = DataFactory.createMockDailyRecord(DATE, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          clinicalEpisodeId: 'parent-episode',
          clinicalCrib: undefined,
        }),
      },
    });
    const policy = buildGuardedDailyRecordPatchPolicy({
      patch,
      mergedPatches: patch,
      baseRecord,
      options,
      readRemoteRecord: vi.fn(),
    });
    return buildGuardedDailyRecordRemoteWriteOptions({
      options,
      policy,
      syncContract: buildDailyRecordSyncContract(baseRecord, { changedPaths: Object.keys(patch) }),
      isReclassification,
      baseRecord,
    });
  };

  // A receipt makes the controller adopt the returned record; only confirmed writes may get one.
  describe('guarded remote write options: committed record receipt', () => {
    it('asks the atomic write for its committed record when the command needs confirmation', () => {
      const rayenCheckpoint = buildOptions(
        { rayenSync: { at: 'now', by: 'rayen' } },
        {
          authoringSession: captureAuthoringSession(),
          requireAtomicCas: true,
          requireConfirmedRecord: true,
          requireRemoteAuthorityFirst: true,
        }
      );
      const cribCreation = buildOptions(
        {
          'beds.R1.clinicalCrib': DataFactory.createMockPatient('R1', {
            bedMode: 'Cuna',
            clinicalEpisodeId: 'crib-episode',
            patientName: 'RN Sintético',
          }),
        },
        {
          authoringSession: captureAuthoringSession(),
          clinicalCribCreate: {
            bedId: 'R1',
            confirmedLastUpdated: `${DATE}T10:00:00.000Z`,
            confirmedParent: { clinicalEpisodeId: 'parent-episode' },
          },
        }
      );

      expect(rayenCheckpoint).toMatchObject({
        requireAtomicCas: true,
        returnCommittedRecord: true,
      });
      expect(cribCreation).toMatchObject({ requireAtomicCas: true, returnCommittedRecord: true });
    });

    it('keeps plain local-first writes, including reclassification, receipt-less', () => {
      const reclassification = buildOptions(
        { discharges: [], cma: [] } as DailyRecordPatch,
        { authoringSession: captureAuthoringSession() },
        true
      );
      const plainEdit = buildOptions(
        { 'beds.R1.pathology': 'Dx sintético' },
        { authoringSession: captureAuthoringSession() }
      );

      expect(reclassification.requireAtomicCas).toBe(true);
      expect(reclassification).not.toHaveProperty('returnCommittedRecord');
      expect(plainEdit).not.toHaveProperty('returnCommittedRecord');
    });
  });
});

describe('dailyRecordInitializationSupport', () => {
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

  it('carries occupied operational locations and drops legacy or empty extra beds', () => {
    const previous = buildRecord('2026-02-18');
    previous.activeExtraBeds = ['E1', 'E2', 'CMA_R1', 'BOX1', 'BOX2'];
    previous.beds.E1 = buildPatient('E1');
    previous.beds.CMA_R1 = buildPatient('CMA_R1');
    previous.beds.BOX1 = buildPatient('BOX1');

    const result = buildInitializedDayRecord('2026-02-19', previous);

    expect(result.activeExtraBeds.sort()).toEqual(['BOX1', 'CMA_R1']);
    expect(result.beds.E1).toBeUndefined();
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
      expect(() => assertDailyRecordDate('2026-02-19', 'getForDate')).not.toThrow();
      expect(() => assertDailyRecordDate('19-02-2026', 'getForDate')).toThrow(
        /Invalid date format/
      );
    });

    it('validates ISO date for getPreviousDay query', () => {
      expect(() => assertDailyRecordDate('2026-02-19', 'getPreviousDay')).not.toThrow();
      expect(() => assertDailyRecordDate('2026/02/19', 'getPreviousDay')).toThrow(
        /Invalid date format/
      );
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
        event(`run-${index}`, `2026-07-14T11:${String(index).padStart(2, '0')}:00.000Z`, 'complete')
      )
    );
    expect(bounded).toHaveLength(MAX_RAYEN_SYNC_HISTORY);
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

  it('creates a local runtime read result from a migrated candidate', () => {
    const record = buildRecord('2026-04-15', '2026-04-15T12:00:00.000Z');
    const result = createLocalRuntimeReadResult(record.date, record, 'previous');
    expect(result.record).not.toBe(record);
    expect(result.repairApplied).toBe(true);
    expect(result.conflictSummary?.kind).toBe('repair_applied');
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
