import {
  encounter,
  newborn,
  REFERENCE,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import type { RayenSourceHealth } from '@/features/rayen-import/bridge/extensionHealthBridge';
import { normalizeSourceExpiry } from '@/features/rayen-import/bridge/sourceHealthExpiry';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { associateClinicalCribsWithMothers } from '@/features/rayen-import/domain/clinicalCribMaternalAssociation';
import { findManualPatientDuplicate } from '@/features/rayen-import/domain/manualPatientImportPolicy';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { getRayenImportErrorMessage } from '@/features/rayen-import/workflow/rayenImportState';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { isSameRut } from '@/utils/rutUtils';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

describe('sourceDocumentWithLetters', () => {
  // Owner decision 2026-11-12: a source document with letters (other than a final K check digit)
  // is a passport and is stored as one, from new cases on. Stored patients keep their document.

  const record = (beds: DailyRecord['beds'] = {}): DailyRecord => ({
    date: '2026-07-08',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const passportSource = (run: string) =>
    encounter({ encounterId: 'PASSPORT-EP', run, firstGivenName: 'Sintética' });

  const sync = (current: DailyRecord, encounters: ReturnType<typeof encounter>[]) => {
    const diff = reconcileCensus(current, snapshotOf(encounters), { reference: REFERENCE });
    const saved = applyCensusImportDiff(current, diff, {
      idFactory: () => 'SYNTHETIC',
      now: REFERENCE,
      syncRunId: 'SYNTHETIC',
    }).record;
    return { diff, saved };
  };

  describe('a source document with letters is a passport in a new case', () => {
    it.each([
      ['1234567A', '1234567A'],
      ['12A3456785', '12A3456785'],
      ['12345678-5X', '12345678-5X'],
      [' 1234567a ', '1234567A'],
      // A lone K kept its earlier passport shape: Laboratorio, form and CUDYR recovery read the type.
      ['K', 'K'],
      [' k ', 'K'],
      ['-K', '-K'],
    ])('maps %j as the passport %j', (run, rut) => {
      const { patient } = rayenToPatientData(passportSource(run), REFERENCE);
      expect(patient.rut).toBe(rut);
      expect(patient.documentType).toBe('Pasaporte');
    });

    it.each([
      ['12.345.678-5', '12.345.678-5'],
      ['123456785', '12.345.678-5'],
      ['10000013k', '10.000.013-K'],
      // A mistyped check digit stays a RUT, formatted as today.
      ['123456789', '12.345.678-9'],
    ])('keeps the RUT %j as %j', (run, rut) => {
      const { patient } = rayenToPatientData(passportSource(run), REFERENCE);
      expect(patient.rut).toBe(rut);
      expect(patient.documentType).toBe('RUT');
    });

    it('admits a new episode with letters as a passport and stores it that way', () => {
      const { diff, saved } = sync(record(), [passportSource('1234567A')]);
      expect(diff.admissions).toHaveLength(1);
      expect(diff.admissions[0].patient).toMatchObject({
        rut: '1234567A',
        documentType: 'Pasaporte',
      });
      expect(saved.beds.H5C1).toMatchObject({ rut: '1234567A', documentType: 'Pasaporte' });
    });
  });

  describe('a stored patient keeps its document when the same episode arrives with letters', () => {
    it.each([
      ['12A3456785', '12.345.678-5'],
      ['1234567A', '123.456-7'],
      // The earlier mapper kept an inner K among the digits.
      ['12K3456785', '12K.345.678-5'],
    ])('incoming %j leaves the stored RUT %j untouched', (run, storedRut) => {
      const source = passportSource(run);
      const stored: PatientData = {
        ...rayenToPatientData(source, REFERENCE).patient,
        rut: storedRut,
        documentType: 'RUT',
        identityStatus: 'official',
      };
      const current = record({ [stored.bedId]: stored });
      const { diff, saved } = sync(current, [source]);
      const fields = diff.updates.flatMap(update => update.changes.map(change => change.field));
      expect(fields).not.toContain('rut');
      expect(fields).not.toContain('documentType');
      expect(diff.admissions).toEqual([]);
      expect(diff.discharges).toEqual([]);
      expect(diff.conflicts).toEqual([]);
      expect(saved.beds[stored.bedId]).toMatchObject({
        rut: storedRut,
        documentType: 'RUT',
        identityStatus: 'official',
      });
    });

    it('a stored passport of this episode stays the same passport', () => {
      const source = passportSource('1234567A');
      const stored = rayenToPatientData(source, REFERENCE).patient;
      const { diff } = sync(record({ [stored.bedId]: stored }), [source]);
      expect(diff.updates).toEqual([]);
      expect(diff.unchangedCount).toBe(1);
    });
  });

  describe('a new passport never crosses another census patient by its digits', () => {
    const rutHolder = () =>
      encounter({
        encounterId: 'RUT-EP',
        run: '123.456-7',
        firstGivenName: 'Otra',
        firstFamilyName: 'Sintética',
        bed: 'C2',
      });

    it('is admitted as a different person from the RUT with the same digits', () => {
      const other = rutHolder();
      const stored = rayenToPatientData(other, REFERENCE).patient;
      const current = record({ [stored.bedId]: stored });
      const { diff, saved } = sync(current, [other, passportSource('1234567A')]);
      expect(diff.moves).toEqual([]);
      expect(diff.updates).toEqual([]);
      expect(diff.admissions.map(entry => entry.bedId)).toEqual(['H5C1']);
      expect(isSameRut(saved.beds.H5C1?.rut, saved.beds[stored.bedId]?.rut)).toBe(false);
      expect(saved.beds[stored.bedId]).toMatchObject({ rut: '123.456-7', documentType: 'RUT' });
    });

    it('is not reported as the manual import duplicate of that RUT', () => {
      const passport = rayenToPatientData(passportSource('1234567A'), REFERENCE).patient;
      expect(
        findManualPatientDuplicate(record({ H5C1: passport }), {
          rut: '123.456-7',
          encounterId: 'RUT-EP',
        })
      ).toBeNull();
    });

    it('is not the mother of a newborn that carries those digits as a RUN', () => {
      const mother = passportSource('1234567A');
      const child = { ...newborn(), run: '123.456-7', firstGivenName: 'RN de Otra' };
      const [, crib] = associateClinicalCribsWithMothers(
        [mother, child].map(source => ({
          encounter: source,
          mapped: rayenToPatientData(source, REFERENCE),
        })),
        () => undefined,
        () => undefined
      );
      expect(crib.maternalAssociationConflict).toBe('unmatched');
    });

    it('a readmission of the same passport is the same person by its text, never by digits', () => {
      const passport = rayenToPatientData(passportSource('1234567A'), REFERENCE).patient;
      const census = record({ H5C1: passport });
      expect(
        findManualPatientDuplicate(census, { rut: '1234567-a', encounterId: 'NEXT-EP' })
      ).toEqual({ kind: 'rut', bedId: 'H5C1' });
      expect(
        findManualPatientDuplicate(census, { rut: '1234567B', encounterId: 'NEXT-EP' })
      ).toBeNull();
    });
  });
});

describe('sourceHealthExpiry', () => {
  const ready: RayenSourceHealth = {
    status: 'ready',
    message: 'Sesión vigente',
    reason: 'connected',
  };
  describe('source health expiry', () => {
    it('la expiración absoluta prevalece sobre un verde y contador contradictorios', () => {
      const source = normalizeSourceExpiry(
        { ...ready, expiresAt: 1000, remainingSeconds: 600 },
        'Ficha Médico',
        1000,
        900
      );
      expect(source.status).toBe('stale');
      expect(source.reason).toBe('session_expired');
      expect(source.message).toContain('venció');
    });
    it('descuenta el tiempo transcurrido de reportes sin fecha absoluta', () => {
      expect(
        normalizeSourceExpiry({ ...ready, remainingSeconds: 1 }, 'Ficha Médico', 2000, 1000).status
      ).toBe('stale');
    });
    it('normalizar repetidamente no descuenta dos veces el tiempo', () => {
      const once = normalizeSourceExpiry(
        { ...ready, remainingSeconds: 60 },
        'Ficha Médico',
        2000,
        1000
      );
      expect(normalizeSourceExpiry(once, 'Ficha Médico', 2000, 1000)).toEqual(once);
    });
    it('no inventa caducidad y no revive una fuente sin conexión', () => {
      expect(normalizeSourceExpiry(ready, 'Ficha Médico', 2000, 1000)).toEqual(ready);
      expect(
        normalizeSourceExpiry(
          { ...ready, status: 'stale', expiresAt: 10000 },
          'Ficha Médico',
          2000,
          1000
        ).status
      ).toBe('stale');
    });
  });
});

describe('specialtyAuthorityIntegration', () => {
  const require = createRequire(import.meta.url);
  const {
    protectSpecialtyDecisions,
  } = require('../../../functions/lib/specialty/specialtyDecisionContract.js');
  const reference = new Date('2026-09-28T16:00:00Z');
  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'synthetic-episode',
    run: '111111111',
    firstGivenName: 'Synthetic',
    firstFamilyName: 'Patient',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-09-27T10:00:00-05:00',
    diagnosis: 'Updated diagnosis',
    treatingPhysicianId: 'synthetic-physician',
    treatingPhysicianSpecialty: 'Med Interna',
    ...overrides,
  });
  const patient = (source: RayenEncounter, overrides: Partial<PatientData> = {}): PatientData => ({
    ...rayenToPatientData(source, reference).patient,
    pathology: 'Previous diagnosis',
    specialty: '',
    ...overrides,
  });
  const record = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2026-09-28',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });
  const preview = (current: DailyRecord, encounters: RayenEncounter[]) =>
    reconcileCensus(
      current,
      { capturedAt: reference.toISOString(), facilityId: 1342, encounters },
      { reference }
    );
  const apply = (current: DailyRecord, diff: ReturnType<typeof preview>) =>
    applyCensusImportDiff(current, diff, {
      idFactory: () => 'synthetic-id',
      now: reference,
      syncRunId: 'synthetic-run',
    }).record;
  const authorize = (remoteRecord: DailyRecord, candidate: DailyRecord) =>
    protectSpecialtyDecisions({
      remoteRecord,
      candidate,
      guardScalarChanges: true,
      actorUid: 'synthetic-user',
      mutationId: 'synthetic-mutation',
      now: reference.toISOString(),
    });
  const manual = (episodeId: string): NonNullable<PatientData['specialtyAssignment']> => ({
    schemaVersion: 3,
    episodeId,
    decisionId: 'synthetic-decision',
    recordDate: '2026-09-28',
    source: 'manual',
    actorUid: 'synthetic-user',
    decidedAt: reference.toISOString(),
  });

  describe('Rayen import against specialty server authority', () => {
    it.each(['pending', 'manually-unassigned', 'assigned'] as const)(
      'syncs other fields with a %s specialty',
      state => {
        const source = encounter();
        const existing = patient(source, {
          specialty: state === 'assigned' ? 'Cirugía' : '',
          ...(state !== 'pending' ? { specialtyAssignment: manual(source.encounterId) } : {}),
        });
        const remote = record({ H5C1: existing });
        const diff = preview(remote, [source]);
        expect(
          diff.updates.flatMap(entry => entry.changes).some(change => change.field === 'specialty')
        ).toBe(false);
        const next = apply(remote, diff);
        expect(() => authorize(remote, next)).not.toThrow();
        expect(next.beds.H5C1.pathology).toBe(source.diagnosis);
        expect(next.beds.H5C1.specialty).toBe(existing.specialty);
        expect(next.beds.H5C1.specialtyAssignment).toEqual(existing.specialtyAssignment);
        expect(remote.beds.H5C1.pathology).toBe('Previous diagnosis');
      }
    );

    it.each(['', 'Cirugía'])(
      'ignores specialty changes in an older preview, including manual blank (%s)',
      specialty => {
        const source = encounter();
        const remote = record({
          H5C1: patient(source, { specialty, specialtyAssignment: manual(source.encounterId) }),
        });
        const diff = preview(remote, [source]);
        diff.updates[0].changes.push({ field: 'specialty', from: '', to: 'Med Interna' });
        const next = apply(remote, diff);
        expect(() => authorize(remote, next)).not.toThrow();
        expect(next.beds.H5C1.specialty).toBe(specialty);
        expect(next.beds.H5C1.pathology).toBe(source.diagnosis);
      }
    );

    it.each(['', 'Otro'])('preserves an existing clinical crib specialty (%s)', specialty => {
      const mother = encounter();
      const child = encounter({
        encounterId: 'synthetic-child',
        firstGivenName: 'RN de Synthetic',
        run: '222222222',
        room: 'Cunas',
        bed: 'CH5C1',
        clinicalCribParentBedId: 'H5C1',
      });
      const crib = patient(child, { specialty, specialtyAssignment: manual(child.encounterId) });
      const remote = record({
        H5C1: patient(mother, { biologicalSex: 'Femenino', clinicalCrib: crib }),
      });
      const next = apply(remote, preview(remote, [mother, child]));
      expect(() => authorize(remote, next)).not.toThrow();
      expect(next.beds.H5C1.clinicalCrib?.pathology).toBe(child.diagnosis);
      expect(next.beds.H5C1.clinicalCrib?.specialty).toBe(specialty);
      expect(next.beds.H5C1.clinicalCrib?.specialtyAssignment).toEqual(crib.specialtyAssignment);
    });

    it('preserves a crib decision made after preview, while applying its other changes', () => {
      const mother = encounter();
      const child = encounter({
        encounterId: 'synthetic-child',
        firstGivenName: 'RN de Synthetic',
        run: '222222222',
        room: 'Cunas',
        bed: 'CH5C1',
        clinicalCribParentBedId: 'H5C1',
      });
      const before = record({
        H5C1: patient(mother, { biologicalSex: 'Femenino', clinicalCrib: patient(child) }),
      });
      const diff = preview(before, [mother, child]);
      const fresh = structuredClone(before);
      Object.assign(fresh.beds.H5C1.clinicalCrib!, {
        specialty: '',
        specialtyAssignment: manual(child.encounterId),
      });
      const next = apply(fresh, diff);
      expect(() => authorize(fresh, next)).not.toThrow();
      expect(next.beds.H5C1.clinicalCrib?.specialtyAssignment).toEqual(manual(child.encounterId));
      expect(next.beds.H5C1.clinicalCrib?.pathology).toBe(child.diagnosis);
    });

    it('preserves a legacy crib scalar selected after preview when RUN and admission match', () => {
      const mother = encounter();
      const child = encounter({
        encounterId: 'synthetic-child',
        firstGivenName: 'RN de Synthetic',
        run: '222222222',
        room: 'Cunas',
        bed: 'CH5C1',
        clinicalCribParentBedId: 'H5C1',
      });
      const before = record({
        H5C1: patient(mother, {
          biologicalSex: 'Femenino',
          clinicalCrib: patient(child, { clinicalEpisodeId: undefined }),
        }),
      });
      const diff = preview(before, [mother, child]);
      const fresh = structuredClone(before);
      fresh.beds.H5C1.clinicalCrib!.specialty = 'Otro';
      const next = apply(fresh, diff);
      expect(next.beds.H5C1.clinicalCrib?.specialty).toBe('Otro');
      expect(() => authorize(fresh, next)).not.toThrow();
      expect(next.beds.H5C1.clinicalCrib?.specialty).toBe('Otro');
      expect(next.beds.H5C1.clinicalCrib?.pathology).toBe(child.diagnosis);
    });

    it('does not carry a previous crib decision into a replacement episode', () => {
      const mother = encounter();
      const child = encounter({
        encounterId: 'synthetic-child',
        firstGivenName: 'RN de Synthetic',
        run: '222222222',
        room: 'Cunas',
        bed: 'CH5C1',
        clinicalCribParentBedId: 'H5C1',
      });
      const remote = record({
        H5C1: patient(mother, {
          biologicalSex: 'Femenino',
          clinicalCrib: patient(child, {
            specialty: 'Otro',
            specialtyAssignment: manual(child.encounterId),
          }),
        }),
      });
      const diff = preview(remote, [mother, child]);
      const replacement = patient({ ...child, encounterId: 'replacement-episode' });
      const change = diff.updates
        .flatMap(entry => entry.changes)
        .find(entry => entry.field === 'clinicalCrib')!;
      change.to = replacement;
      const next = apply(remote, diff);
      expect(next.beds.H5C1.clinicalCrib?.specialtyAssignment).toBeUndefined();
      expect(() => authorize(remote, next)).not.toThrow();
      expect(next.beds.H5C1.clinicalCrib?.specialty).toBe('');
    });

    it('leaves new admission specialty decisions to the server', () => {
      const remote = record({});
      const next = apply(remote, preview(remote, [encounter()]));
      expect(() => authorize(remote, next)).not.toThrow();
      expect(next.beds.H5C1.specialty).toBe('');
      expect(next.beds.H5C1.pathology).toBe('Updated diagnosis');
    });

    it('explains the specialty conflict without suggesting an arbitrary assignment', () => {
      expect(
        getRayenImportErrorMessage(new Error('Specialty change requires explicit intent.'))
      ).toBe(
        'La sincronización se detuvo porque intentaba modificar una especialidad protegida. Actualiza la aplicación y vuelve a sincronizar. No necesitas asignar una especialidad para sincronizar.'
      );
      expect(getRayenImportErrorMessage(new Error('Other failure'))).toBe('Other failure');
    });
  });
});
