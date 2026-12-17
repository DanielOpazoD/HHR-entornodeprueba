import { CUDYR_SCORE_FIELDS } from '@/domain/cudyr/cudyrCompletion';
import {
  createPartialUpdateDailyRecordCommand,
  createSaveDailyRecordCommand,
} from '@/services/repositories/contracts/dailyRecordCommands';
import type { PartialUpdateDailyRecordOptions } from '@/services/repositories/contracts/dailyRecordCommands';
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
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { buildDailyRecordSyncContract } from '@/services/storage/sync/syncTaskContractPolicy';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { CudyrScore } from '@/types/domain/cudyr';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { describe, expect, it, vi } from 'vitest';

describe('dailyRecordClinicalDomainService', () => {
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

    it('prepares carryover patient by clearing cudyr and inheriting night notes', () => {
      const source = buildPatient('R1', {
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
            currentStatus: 'confirmed_current',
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
          currentStatus: 'confirmed_current',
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
    });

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
