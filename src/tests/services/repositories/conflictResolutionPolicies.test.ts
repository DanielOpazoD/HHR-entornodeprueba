import { createEmptyPatient } from '@/domain/patient/patientFactory';
import {
  resolveDailyRecordConflict,
  resolveDailyRecordConflictWithTrace,
} from '@/services/repositories/conflictResolutionMatrix';
import { assertAdmissionDatePersistencePolicy } from '@/services/repositories/dailyRecordAdmissionDateWritePolicy';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { PatientStatus } from '@/types/domain/patientClassification';
import { describe, expect, it } from 'vitest';

const makeRecord = (date: string, lastUpdated: string): DailyRecord => ({
  date,
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated,
  nurses: [],
  activeExtraBeds: [],
});

describe('conflictResolutionClinicalDerived', () => {
  type Holder = Record<string, unknown>;

  const DATE = '2026-11-02';
  const marker = { version: 1, generation: 'gen_synthetic_a' };

  const moved = (label: string) => ({
    clinicalSyncCheckpoint: {
      version: 3,
      fingerprintVersion: 1,
      sources: { vitals: { watermark: label } },
    },
    vitalSignsHistory: [
      { recordedDate: DATE, recordedAt: `${DATE}T08:00:00`, heartRate: 80, author: label },
    ],
  });

  const patient = (clinicalEpisodeId: string, extra: Holder = {}): Holder => ({
    bedId: 'R1',
    patientName: `Paciente sintético ${clinicalEpisodeId}`,
    rut: '11.111.111-1',
    clinicalEpisodeId,
    ...extra,
  });

  const record = (
    lastUpdated: string,
    beds: Record<string, Holder>,
    extra: Holder = {}
  ): DailyRecord =>
    asStoredDailyRecordShape({
      date: DATE,
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated,
      nurses: [],
      activeExtraBeds: [],
      ...extra,
    });

  const holder = (value: DailyRecord, bedId: string, crib = false): Holder => {
    const bed = (value.beds as unknown as Record<string, Holder>)[bedId];
    return crib ? (bed.clinicalCrib as Holder) : bed;
  };

  // The remote was split after the local copy was read: ep_a lives in its document (nothing
  // embedded), ep_b's newborn is not split yet (its embedded copy is the only one).
  const splitRemote = () =>
    record(
      `${DATE}T10:00:00.000Z`,
      {
        R1: patient('ep_a', { handoffNote: 'remota' }),
        R2: patient('ep_b', { bedId: 'R2', clinicalCrib: patient('ep_b_rn', moved('remote-rn')) }),
      },
      { clinicalDerivedLayout: marker, meta: { revision: 8 } }
    );

  // Newer local copy taken before the split: it still embeds every moved field.
  const preSplitLocal = () =>
    record(
      `${DATE}T10:05:00.000Z`,
      {
        R1: patient('ep_a', { ...moved('local-a'), handoffNote: 'local' }),
        R2: patient('ep_b', {
          bedId: 'R2',
          ...moved('local-b'),
          clinicalCrib: patient('ep_b_rn', moved('local-rn')),
        }),
      },
      { meta: { revision: 6 } }
    );

  describe('conflict auto-merge of a pre-split local copy against a split remote', () => {
    it.each([
      ['the whole record', ['*']],
      ['a moved-field path', ['beds.R1.vitalSignsHistory', 'beds.R2.clinicalSyncCheckpoint']],
      ['a whole bed', ['beds.R1', 'beds.R2']],
    ])(
      'takes moved fields, marker and meta only from the remote when merging %s',
      (_label, paths) => {
        const { record: merged, trace } = resolveDailyRecordConflictWithTrace(
          splitRemote(),
          preSplitLocal(),
          { changedPaths: paths }
        );

        expect(merged.clinicalDerivedLayout).toEqual(marker);
        expect((merged as unknown as { meta: unknown }).meta).toEqual({ revision: 8 });
        // Absent on the remote = absent in the result: no resurrected embedded copy.
        ['R1', 'R2'].forEach(bedId => {
          expect('vitalSignsHistory' in holder(merged, bedId)).toBe(false);
          expect('clinicalSyncCheckpoint' in holder(merged, bedId)).toBe(false);
        });
        // The newborn's only (embedded) copy is kept, from the remote.
        expect(holder(merged, 'R2', true)).toMatchObject(moved('remote-rn'));
        expect(trace.entries).toContainEqual({
          path: 'clinicalDerivedLayout',
          strategy: 'copy_remote_value',
          winner: 'remote',
          reason: 'clinical_derived_remote_only',
        });
      }
    );

    it('still merges every other field as before (the newer local narrative wins)', () => {
      const merged = resolveDailyRecordConflict(splitRemote(), preSplitLocal(), {
        changedPaths: ['*'],
      });
      expect(holder(merged, 'R1').handoffNote).toBe('local');
      expect(merged.lastUpdated).toBe(`${DATE}T10:05:00.000Z`);
    });

    it('drops a local marker when the remote day has none', () => {
      const local = record(
        `${DATE}T10:05:00.000Z`,
        { R1: patient('ep_a') },
        { clinicalDerivedLayout: marker }
      );
      const merged = resolveDailyRecordConflict(
        record(`${DATE}T10:00:00.000Z`, { R1: patient('ep_a') }),
        local,
        {
          changedPaths: ['*'],
        }
      );
      expect('clinicalDerivedLayout' in merged).toBe(false);
    });
  });

  describe('conflict auto-merge on unmarked days', () => {
    it('keeps today’s merge: a local moved field survives when the remote lacks it', () => {
      const remote = record(
        `${DATE}T10:00:00.000Z`,
        { R1: patient('ep_a') },
        { meta: { revision: 8 } }
      );
      const local = record(`${DATE}T10:05:00.000Z`, { R1: patient('ep_a', moved('local-a')) });
      const { record: merged, trace } = resolveDailyRecordConflictWithTrace(remote, local, {
        changedPaths: ['beds.R1.vitalSignsHistory'],
      });

      expect(holder(merged, 'R1').vitalSignsHistory).toEqual(moved('local-a').vitalSignsHistory);
      expect('clinicalDerivedLayout' in merged).toBe(false);
      expect(trace.entries.map(entry => entry.reason)).not.toContain(
        'clinical_derived_remote_only'
      );
    });

    it('keeps today’s per-field policy for both moved fields', () => {
      const remote = record(`${DATE}T10:00:00.000Z`, { R1: patient('ep_a', moved('remote-a')) });
      const local = record(`${DATE}T10:05:00.000Z`, { R1: patient('ep_a', moved('local-a')) });
      const merged = resolveDailyRecordConflict(remote, local, { changedPaths: ['*'] });
      // vitalSignsHistory is remote-canonical and the checkpoint merges by id, exactly as before.
      expect(holder(merged, 'R1').vitalSignsHistory).toEqual(moved('remote-a').vitalSignsHistory);
      expect(holder(merged, 'R1').clinicalSyncCheckpoint).toEqual(
        moved('local-a').clinicalSyncCheckpoint
      );
    });
  });
});

describe('conflictResolutionLegacyPrimitiveObjects', () => {
  // Stored legacy days can hold a primitive where the type now expects an object; the record
  // salvage in zodSafeParsers keeps a truthy numeric checklist, for example.
  const storedDay = (fields: Record<string, unknown>): DailyRecord =>
    asStoredDailyRecordShape({
      date: '2026-11-15',
      beds: {},
      lastUpdated: '2026-11-15T12:00:00Z',
      ...fields,
    });

  const mergedStructure = {
    date: '2026-11-15',
    beds: {},
    lastUpdated: '2026-11-15T12:00:00.000Z',
    discharges: [],
    transfers: [],
    cma: [],
    nurses: [],
    nursesDayShift: [],
    nursesNightShift: [],
    tensDayShift: [],
    tensNightShift: [],
    activeExtraBeds: [],
    rayenSyncHistory: [],
    rayenBedCollisionResolutions: [],
  };

  const structureTrace = [
    {
      path: 'nursesDayShift',
      strategy: 'merge_fixed_staffing_slots',
      winner: 'merged',
      reason: 'staffing_slots_prefer_local_fill_vacancies',
    },
    {
      path: 'beds',
      strategy: 'merge_beds',
      winner: 'merged',
      reason: 'clinical_merge_union_by_bed_id',
    },
    ...['discharges', 'transfers', 'cma'].map(path => ({
      path,
      strategy: 'merge_array_by_id',
      winner: 'merged',
      reason: 'local_changed_path_preserve_remote_tombstones',
    })),
    ...['nursesNightShift', 'tensDayShift', 'tensNightShift'].map(path => ({
      path,
      strategy: 'merge_fixed_staffing_slots',
      winner: 'merged',
      reason: 'staffing_slots_prefer_local_fill_vacancies',
    })),
    {
      path: 'activeExtraBeds',
      strategy: 'merge_unique_primitive_array',
      winner: 'merged',
      reason: 'staffing_union_prefer_local_order',
    },
    {
      path: 'rayenBedCollisionResolutions',
      strategy: 'merge_array_by_id',
      winner: 'merged',
      reason: 'union_preserve_local_override',
    },
  ];

  describe('conflict resolution with a legacy primitive in an object field', () => {
    it('merges a remote text signature with a local signature object as before', () => {
      const result = resolveDailyRecordConflictWithTrace(
        storedDay({ medicalSignature: 'old' }),
        storedDay({ medicalSignature: { doctorName: 'Synthetic' } })
      );

      expect(result.record).toEqual({
        ...mergedStructure,
        medicalSignature: { 0: 'o', 1: 'l', 2: 'd', doctorName: 'Synthetic' },
      });
      expect(result.trace.entries).toEqual([
        ...structureTrace,
        {
          path: 'medicalSignature',
          strategy: 'merge_object',
          winner: 'merged',
          reason: 'merge_object_fields',
        },
        ...['0', '1', '2'].map(index => ({
          path: `medicalSignature.${index}`,
          strategy: 'scalar_policy',
          winner: 'remote',
          reason: 'local_undefined_fallback',
        })),
        {
          path: 'medicalSignature.doctorName',
          strategy: 'scalar_policy',
          winner: 'local',
          reason: 'remote_undefined_fallback',
        },
      ]);
    });

    it('merges a remote numeric checklist with a local checklist object as before', () => {
      const result = resolveDailyRecordConflictWithTrace(
        storedDay({ handoffDayChecklist: 7 }),
        storedDay({ handoffDayChecklist: { x: true } })
      );

      expect(result.record).toEqual({ ...mergedStructure, handoffDayChecklist: { x: true } });
      expect(result.trace.entries).toEqual([
        ...structureTrace,
        {
          path: 'handoffDayChecklist',
          strategy: 'merge_object',
          winner: 'merged',
          reason: 'handoff_merge_object_fields',
        },
        {
          path: 'handoffDayChecklist.x',
          strategy: 'scalar_policy',
          winner: 'local',
          reason: 'remote_undefined_fallback',
        },
      ]);
    });
  });
});

describe('conflictResolutionMatrix.censusMovements', () => {
  describe('conflictResolutionMatrix census movement policies', () => {
    it('preserves diagnosis when an explicit bed move merges over an empty remote target bed', () => {
      const remote = makeRecord('2026-07-01', '2026-07-01T13:00:00.000Z');
      remote.beds = {
        H2C1: {
          ...createEmptyPatient('H2C1'),
          patientName: 'Pierre-jean',
          rut: '25DF52626',
          admissionDate: '2026-06-29',
          pathology: 'Celulitis pie izquierdo',
          location: 'Sala Hospitalizados',
        },
        H2C2: {
          ...createEmptyPatient('H2C2'),
          patientName: '',
          rut: '',
          pathology: '',
          location: 'Sala Hospitalizados',
        },
      };

      const local = makeRecord('2026-07-01', '2026-07-01T13:05:00.000Z');
      local.beds = {
        H2C1: {
          ...createEmptyPatient('H2C1'),
          patientName: '',
          rut: '',
          pathology: '',
          location: 'Sala Hospitalizados',
        },
        H2C2: {
          ...createEmptyPatient('H2C2'),
          patientName: 'Pierre-jean',
          rut: '25DF52626',
          admissionDate: '2026-06-29',
          pathology: 'Celulitis pie izquierdo',
          location: 'Sala Hospitalizados',
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['beds.H2C1', 'beds.H2C2'],
      });

      expect(resolved.beds.H2C2.patientName).toBe('Pierre-jean');
      expect(resolved.beds.H2C2.rut).toBe('25DF52626');
      expect(resolved.beds.H2C2.pathology).toBe('Celulitis pie izquierdo');
      expect(resolved.beds.H2C1.patientName).toBe('');
    });

    it('preserves an explicit bed move over an empty target bed with residual clinical defaults', () => {
      const remote = makeRecord('2026-07-01', '2026-07-01T13:00:00.000Z');
      remote.beds = {
        R5: {
          ...createEmptyPatient('R5'),
          patientName: 'Paciente Movimiento Local',
          rut: '55.555.555-5',
          admissionDate: '2026-06-30',
          pathology: 'Diagnostico a conservar',
          status: PatientStatus.ESTABLE,
          specialty: 'Med Interna',
          age: '40a',
        },
        R10: {
          ...createEmptyPatient('R10'),
          patientName: '',
          rut: '',
          admissionDate: '',
          pathology: '',
          status: PatientStatus.ESTABLE,
          specialty: 'Med Interna',
          age: '40a',
        },
      };

      const local = makeRecord('2026-07-01', '2026-07-01T13:05:00.000Z');
      local.beds = {
        R5: {
          ...remote.beds.R10,
          bedId: 'R5',
        },
        R10: {
          ...remote.beds.R5,
          bedId: 'R10',
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['beds.R5', 'beds.R10'],
      });

      expect(resolved.beds.R10.patientName).toBe('Paciente Movimiento Local');
      expect(resolved.beds.R10.rut).toBe('55.555.555-5');
      expect(resolved.beds.R10.pathology).toBe('Diagnostico a conservar');
      expect(resolved.beds.R5.patientName).toBe('');
    });

    it('merges movement arrays by id (union with local override)', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.transfers = asStoredDailyRecordShape<DailyRecord['transfers']>([
        { id: 't1', bedId: 'R1', patientName: 'A' },
        { id: 't2', bedId: 'R2', patientName: 'B' },
      ]);

      const local = makeRecord('2026-02-18', '2026-02-18T10:01:00.000Z');
      local.transfers = asStoredDailyRecordShape<DailyRecord['transfers']>([
        { id: 't2', bedId: 'R2', patientName: 'B (local)' },
        { id: 't3', bedId: 'R3', patientName: 'C' },
      ]);

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['transfers'],
      });

      const ids = resolved.transfers.map(item => item.id);
      expect(ids).toEqual(['t1', 't2', 't3']);
      expect(resolved.transfers.find(item => item.id === 't2')?.patientName).toBe('B (local)');
    });
  });
});

describe('conflictResolutionNarrativeEpisodePolicy', () => {
  describe('conflict resolution narrative episode policy', () => {
    it('does not carry local handoff narrative into a different remote patient episode', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Nuevo',
          rut: '22.222.222-2',
          admissionDate: '2026-02-18',
          handoffNoteDayShift: '',
          handoffNoteNightShift: '',
          medicalHandoffNote: '',
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Antiguo',
          rut: '11.111.111-1',
          admissionDate: '2026-02-10',
          handoffNoteDayShift: 'Evolucion del paciente antiguo',
          handoffNoteNightShift: 'Noche del paciente antiguo',
          medicalHandoffNote: 'Nota medica del paciente antiguo',
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.beds.R1.patientName).toBe('Paciente Nuevo');
      expect(resolved.beds.R1.rut).toBe('22.222.222-2');
      expect(resolved.beds.R1.handoffNoteDayShift).toBe('');
      expect(resolved.beds.R1.handoffNoteNightShift).toBe('');
      expect(resolved.beds.R1.medicalHandoffNote).toBe('');
    });

    it('does not apply a stale changed-path handoff note to a different remote patient episode', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Nuevo',
          rut: '22.222.222-2',
          admissionDate: '2026-02-18',
          handoffNoteDayShift: '',
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Antiguo',
          rut: '11.111.111-1',
          admissionDate: '2026-02-10',
          handoffNoteDayShift: 'Evolucion stale desde outbox local',
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['beds.R1.handoffNoteDayShift'],
      });

      expect(resolved.beds.R1.patientName).toBe('Paciente Nuevo');
      expect(resolved.beds.R1.handoffNoteDayShift).toBe('');
    });

    it('does not carry local handoff narrative when admission anchors differ without rut', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Nuevo',
          rut: '',
          admissionDate: '2026-02-18',
          handoffNoteDayShift: '',
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Antiguo',
          rut: '',
          admissionDate: '2026-02-10',
          handoffNoteDayShift: 'Evolucion del paciente anterior sin RUT',
        },
      };

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.beds.R1.patientName).toBe('Paciente Nuevo');
      expect(resolved.beds.R1.handoffNoteDayShift).toBe('');
    });

    it('does not carry local structured narrative entries into a different remote patient episode', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Nuevo',
          rut: '22.222.222-2',
          admissionDate: '2026-02-18',
          clinicalEvents: [],
          medicalHandoffEntries: [],
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: asStoredDailyRecordShape<DailyRecord['beds'][string]>({
          bedId: 'R1',
          patientName: 'Paciente Antiguo',
          rut: '11.111.111-1',
          admissionDate: '2026-02-10',
          clinicalEvents: [{ id: 'event-old', name: 'Evento del paciente antiguo' }],
          medicalHandoffEntries: [{ id: 'handoff-old', note: 'Evolucion del paciente antiguo' }],
        }),
      };

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.beds.R1.patientName).toBe('Paciente Nuevo');
      expect(resolved.beds.R1.clinicalEvents).toEqual([]);
      expect(resolved.beds.R1.medicalHandoffEntries).toEqual([]);
    });

    it('does not carry local narrative across same-day readmissions with different admission times', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T18:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Reingresado',
          rut: '11.111.111-1',
          admissionDate: '2026-02-18',
          admissionTime: '18:00',
          handoffNoteDayShift: '',
          clinicalEvents: [],
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T18:05:00.000Z');
      local.beds = {
        R1: asStoredDailyRecordShape<DailyRecord['beds'][string]>({
          bedId: 'R1',
          patientName: 'Paciente Egresado Manana',
          rut: '11.111.111-1',
          admissionDate: '2026-02-18',
          admissionTime: '08:00',
          handoffNoteDayShift: 'Evolucion del episodio de la manana',
          clinicalEvents: [{ id: 'event-morning', name: 'Evento del episodio de la manana' }],
        }),
      };

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.beds.R1.patientName).toBe('Paciente Reingresado');
      expect(resolved.beds.R1.handoffNoteDayShift).toBe('');
      expect(resolved.beds.R1.clinicalEvents).toEqual([]);
    });

    it('uses clinicalEpisodeId as the primary narrative boundary when both sides have one', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T18:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Reingresado',
          rut: '11.111.111-1',
          admissionDate: '2026-02-18',
          admissionTime: '08:00',
          clinicalEpisodeId: 'ep-afternoon',
          handoffNoteDayShift: '',
          clinicalEvents: [],
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T18:05:00.000Z');
      local.beds = {
        R1: asStoredDailyRecordShape<DailyRecord['beds'][string]>({
          bedId: 'R1',
          patientName: 'Paciente Reingresado',
          rut: '11.111.111-1',
          admissionDate: '2026-02-18',
          admissionTime: '08:00',
          clinicalEpisodeId: 'ep-morning',
          handoffNoteDayShift: 'Evolucion de otro episodio',
          clinicalEvents: [{ id: 'event-morning', name: 'Evento de otro episodio' }],
        }),
      };

      const resolved = resolveDailyRecordConflict(remote, local);

      expect(resolved.beds.R1.handoffNoteDayShift).toBe('');
      expect(resolved.beds.R1.clinicalEvents).toEqual([]);
    });

    it('falls back to the patient episode tuple when a hydrated legacy episode id is present', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente con hidratacion',
          rut: '11.111.111-1',
          admissionDate: '2026-02-18',
          clinicalEpisodeId: 'legacy_ep_remote',
          handoffNoteDayShift: '',
          clinicalEvents: [],
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: asStoredDailyRecordShape<DailyRecord['beds'][string]>({
          bedId: 'R1',
          patientName: 'Paciente con hidratacion',
          rut: '11.111.111-1',
          admissionDate: '2026-02-18',
          clinicalEpisodeId: 'legacy_ep_local',
          handoffNoteDayShift: 'Evolucion local del mismo episodio',
          clinicalEvents: [{ id: 'event-local', name: 'Evento local del mismo episodio' }],
        }),
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['beds.R1.handoffNoteDayShift', 'beds.R1.clinicalEvents'],
      });

      expect(resolved.beds.R1.handoffNoteDayShift).toBe('Evolucion local del mismo episodio');
      expect(resolved.beds.R1.clinicalEvents).toEqual([
        expect.objectContaining({ id: 'event-local' }),
      ]);
    });

    it('does not apply stale changed-path structured entries to a different remote patient episode', () => {
      const remote = makeRecord('2026-02-18', '2026-02-18T10:00:00.000Z');
      remote.beds = {
        R1: {
          ...createEmptyPatient('R1'),
          patientName: 'Paciente Nuevo',
          rut: '22.222.222-2',
          admissionDate: '2026-02-18',
          clinicalEvents: [],
        },
      };

      const local = makeRecord('2026-02-18', '2026-02-18T10:05:00.000Z');
      local.beds = {
        R1: asStoredDailyRecordShape<DailyRecord['beds'][string]>({
          bedId: 'R1',
          patientName: 'Paciente Antiguo',
          rut: '11.111.111-1',
          admissionDate: '2026-02-10',
          clinicalEvents: [{ id: 'event-old', name: 'Evento stale desde outbox local' }],
        }),
      };

      const resolved = resolveDailyRecordConflict(remote, local, {
        changedPaths: ['beds.R1.clinicalEvents'],
      });

      expect(resolved.beds.R1.patientName).toBe('Paciente Nuevo');
      expect(resolved.beds.R1.clinicalEvents).toEqual([]);
    });
  });
});

describe('dailyRecordAdmissionDateWritePolicy', () => {
  const buildPatient = (bedId: string, overrides: Partial<PatientData> = {}): PatientData =>
    DataFactory.createMockPatient(bedId, {
      patientName: 'Nadufo Hisabufe Mimasuve',
      rut: '10.000.137-3',
      firstSeenDate: '2026-05-08',
      admissionDate: '2026-05-01',
      location: bedId,
      ...overrides,
    });

  const buildRecord = (date: string, beds: Record<string, PatientData>): DailyRecord =>
    DataFactory.createMockDailyRecord(date, {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          patientName: '',
          rut: '',
          firstSeenDate: undefined,
          admissionDate: '',
          location: 'R1',
        }),
        R2: DataFactory.createMockPatient('R2', {
          patientName: '',
          rut: '',
          firstSeenDate: undefined,
          admissionDate: '',
          location: 'R2',
        }),
        ...beds,
      },
    });

  describe('dailyRecordAdmissionDateWritePolicy carryover episodes', () => {
    it('checks only the edited slot and keeps window errors first on mixed writes', () => {
      const date = '2026-05-09';
      const parent = buildPatient('R1', { clinicalEpisodeId: 'parent' });
      const previous = buildRecord(date, { R1: parent });
      const next = buildRecord(date, {
        R1: {
          ...parent,
          admissionDate: '2026-05-02',
          clinicalCrib: buildPatient('R1', { clinicalEpisodeId: 'crib', firstSeenDate: date }),
        },
      });
      const check = (changedPaths?: string[]) =>
        assertAdmissionDatePersistencePolicy(date, next, previous, { changedPaths });
      expect(() => check(['beds.R1.admissionDate'])).toThrow('solo puede modificarse');
      expect(() => check(['beds.R1.clinicalCrib.admissionDate'])).toThrow('primera aparición');
      expect(() => check()).toThrow(
        expect.objectContaining({
          violations: [
            expect.objectContaining({ path: 'beds.R1.clinicalCrib' }),
            expect.objectContaining({ path: 'beds.R1' }),
          ],
        })
      );
    });

    it('validates a moved episode against its source, not the former occupant of its destination', () => {
      const moved = buildPatient('H4C2', {
        clinicalEpisodeId: 'episode-moving',
        admissionDate: '2026-10-07',
        admissionTime: '16:17',
        firstSeenDate: undefined,
      });
      const previous = buildRecord('2026-10-21', {
        H4C2: moved,
        R2: buildPatient('R2', {
          patientName: 'Otro paciente',
          rut: '11.111.111-1',
          clinicalEpisodeId: 'episode-departed',
          admissionDate: '2026-10-17',
          firstSeenDate: '2026-10-17',
        }),
      });
      const next = buildRecord('2026-10-21', {
        R2: { ...moved, bedId: 'R2', location: 'R2' },
      });

      expect(() =>
        assertAdmissionDatePersistencePolicy('2026-10-21', next, previous)
      ).not.toThrow();
    });

    it('still rejects an actual admission-date edit while the same episode moves beds', () => {
      const moved = buildPatient('H4C2', {
        clinicalEpisodeId: 'episode-moving',
        admissionDate: '2026-10-07',
        firstSeenDate: '2026-10-07',
      });
      const previous = buildRecord('2026-10-21', { H4C2: moved });
      const next = buildRecord('2026-10-21', {
        R2: { ...moved, bedId: 'R2', location: 'R2', admissionDate: '2026-10-08' },
      });

      expect(() => assertAdmissionDatePersistencePolicy('2026-10-21', next, previous)).toThrow(
        'La fecha de ingreso solo puede modificarse durante el primer día observado del episodio.'
      );
    });

    it('does not compare a new hospitalization against an older episode sharing its document', () => {
      const previous = buildRecord('2026-10-21', {
        R2: buildPatient('R2', {
          clinicalEpisodeId: 'episode-previous',
          admissionDate: '2026-10-07',
          firstSeenDate: '2026-10-07',
        }),
      });
      const next = buildRecord('2026-10-21', {
        R2: buildPatient('R2', {
          clinicalEpisodeId: 'episode-new',
          admissionDate: '2026-10-20',
          firstSeenDate: '2026-10-20',
        }),
      });

      expect(() =>
        assertAdmissionDatePersistencePolicy('2026-10-21', next, previous)
      ).not.toThrow();
    });

    it('keeps the admission-date restriction for a legacy episode without an episode id', () => {
      const patient = buildPatient('R2', {
        clinicalEpisodeId: undefined,
        admissionDate: '2026-10-07',
        firstSeenDate: '2026-10-07',
      });
      const previous = buildRecord('2026-10-21', { R2: patient });
      const next = buildRecord('2026-10-21', {
        R2: { ...patient, admissionDate: '2026-10-08' },
      });
      expect(() => assertAdmissionDatePersistencePolicy('2026-10-21', next, previous)).toThrow(
        'La fecha de ingreso solo puede modificarse durante el primer día observado del episodio.'
      );
    });

    it('allows saving an older episode on a later daily record', () => {
      const record = buildRecord('2026-05-09', {
        R1: buildPatient('R1'),
      });

      expect(() => assertAdmissionDatePersistencePolicy('2026-05-09', record)).not.toThrow();
    });

    it('allows moving an existing episode when admissionDate did not change', () => {
      const previous = buildRecord('2026-05-09', {
        R2: buildPatient('R2'),
      });
      const next = buildRecord('2026-05-09', {
        R1: buildPatient('R1'),
      });

      expect(() =>
        assertAdmissionDatePersistencePolicy('2026-05-09', next, previous)
      ).not.toThrow();
    });

    it('allows clearing one duplicated bed without invalidating the remaining episode', () => {
      const patient = buildPatient('R1');
      const previous = buildRecord('2026-05-09', {
        R1: patient,
        R2: { ...patient, bedId: 'R2', location: 'R2' },
      });
      const next = buildRecord('2026-05-09', {
        R1: patient,
      });

      expect(() =>
        assertAdmissionDatePersistencePolicy('2026-05-09', next, previous)
      ).not.toThrow();
    });

    it('does not let a pre-existing invalid episode block unrelated bed edits on its first seen day', () => {
      const contaminatedPatient = buildPatient('NEO1');
      const previous = buildRecord('2026-05-08', {
        NEO1: contaminatedPatient,
      });
      const next = buildRecord('2026-05-08', {
        NEO1: contaminatedPatient,
        R4: buildPatient('R4', {
          patientName: 'Paciente Nuevo',
          rut: '22.222.222-2',
          firstSeenDate: '2026-05-08',
          admissionDate: '2026-05-08',
        }),
      });

      expect(() =>
        assertAdmissionDatePersistencePolicy('2026-05-08', next, previous)
      ).not.toThrow();
    });

    it('still blocks changing admissionDate for the contaminated existing episode itself', () => {
      const previous = buildRecord('2026-05-08', {
        NEO1: buildPatient('NEO1'),
      });
      const next = buildRecord('2026-05-08', {
        NEO1: buildPatient('NEO1', {
          admissionDate: '2026-05-02',
        }),
      });

      expect(() => assertAdmissionDatePersistencePolicy('2026-05-08', next, previous)).toThrow(
        'La fecha no coincide con la primera aparición observada.'
      );
    });

    it('does not compare a diagnosis patch against another bed with the same RUT', () => {
      const mariaH5C2 = buildPatient('H5C2', {
        patientName: 'Mopef Nifig Cilomuso',
        rut: '10.000.103-9',
        firstSeenDate: '2026-07-01',
        admissionDate: '2026-07-01',
      });
      const mariaR3 = buildPatient('R3', {
        patientName: 'Mopef Nifig Cilomuso',
        rut: '10.000.103-9',
        firstSeenDate: '2026-07-01',
        admissionDate: '2026-07-02',
        pathology: 'Diagnostico anterior',
      });
      const previous = buildRecord('2026-07-03', {
        H5C2: mariaH5C2,
        R3: mariaR3,
      });
      const next = buildRecord('2026-07-03', {
        H5C2: mariaH5C2,
        R3: {
          ...mariaR3,
          pathology: 'Diagnostico actualizado',
        },
      });

      expect(() =>
        assertAdmissionDatePersistencePolicy('2026-07-03', next, previous, {
          changedPaths: ['beds.R3.pathology'],
        })
      ).not.toThrow();
    });

    it('does not let a non-bed handoff patch surface unrelated admission-date debt', () => {
      const mariaH5C2 = buildPatient('H5C2', {
        patientName: 'Mopef Nifig Cilomuso',
        rut: '10.000.103-9',
        firstSeenDate: '2026-07-01',
        admissionDate: '2026-07-01',
      });
      const mariaR3 = buildPatient('R3', {
        patientName: 'Mopef Nifig Cilomuso',
        rut: '10.000.103-9',
        firstSeenDate: '2026-07-01',
        admissionDate: '2026-07-02',
      });
      const previous = buildRecord('2026-07-03', {
        H5C2: mariaH5C2,
        R3: mariaR3,
      });
      const next = {
        ...previous,
        handoffNoteDayShift: 'Entrega actualizada',
      };

      expect(() =>
        assertAdmissionDatePersistencePolicy('2026-07-03', next, previous, {
          changedPaths: ['handoffNoteDayShift'],
        })
      ).not.toThrow();
    });
  });
});
