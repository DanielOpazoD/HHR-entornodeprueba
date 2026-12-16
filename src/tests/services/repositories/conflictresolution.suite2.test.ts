import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveDailyRecordConflict } from '@/services/repositories/conflictResolutionMatrix';
import { assertAdmissionDatePersistencePolicy } from '@/services/repositories/dailyRecordAdmissionDateWritePolicy';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it } from 'vitest';

describe('conflictResolutionNarrativeEpisodePolicy', () => {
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
