import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { Specialty } from '@/types/domain/patientClassification';
import { describe, expect, it } from 'vitest';

describe('reconcileCensusActiveBedEvidence', () => {
  const REFERENCE = new Date('2026-07-08T12:00:00-06:00');

  const makeEncounter = (overrides: Partial<RayenEncounter>): RayenEncounter => ({
    encounterId: '142202',
    run: '78971495',
    firstGivenName: 'Reina',
    firstFamilyName: 'Haoa',
    birthDate: '1980-01-01',
    service: 'Área quirúrgica indiferenciada',
    room: 'CMA R2',
    bed: 'CMAR2',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Hospitalización',
    ...overrides,
  });

  const makeRecord = (bedId: string, patient: PatientData): DailyRecord => ({
    date: '2026-07-08',
    beds: { [bedId]: { ...patient, bedId } },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const snapshotWithActiveBed = (encounterId: string, bedId: string): RayenCensusSnapshot => ({
    capturedAt: '2026-07-08T20:00:00-06:00',
    facilityId: 1342,
    encounters: [],
    isComplete: true,
    activeBedAssignments: [{ encounterId, bedId }],
  });

  describe('reconcileCensus Gestión de Camas active-bed evidence', () => {
    it('keeps an episode active when Ficha omits it after a CMA correction', () => {
      const encounter = makeEncounter({ encounterId: '142202' });
      const { patient } = rayenToPatientData(encounter, REFERENCE);
      const diff = reconcileCensus(
        makeRecord('R2', patient),
        snapshotWithActiveBed('142202', 'R2'),
        {
          reference: REFERENCE,
        }
      );

      expect(diff.pendingAdministrativeDischarges).toHaveLength(0);
      expect(diff.conflicts).toHaveLength(0);
      expect(diff.moves).toHaveLength(0);
      expect(diff.unchangedCount).toBe(1);
      expect(diff.activeClinicalEpisodeIds).toContain('142202');
    });

    it('moves an omitted episode by clinicalEpisodeId instead of patient name', () => {
      const encounter = makeEncounter({ encounterId: '142203', room: 'CMA R1', bed: 'CMAR1' });
      const { patient } = rayenToPatientData(encounter, REFERENCE);
      const diff = reconcileCensus(
        makeRecord('R1', patient),
        snapshotWithActiveBed('142203', 'R2'),
        {
          reference: REFERENCE,
        }
      );

      expect(diff.pendingAdministrativeDischarges).toHaveLength(0);
      expect(diff.moves).toEqual([expect.objectContaining({ fromBedId: 'R1', toBedId: 'R2' })]);
    });

    it('plans an R4 to R1 move on the first pass without duplicating the episode', () => {
      const encounter = makeEncounter({ encounterId: 'episode-bed-move', room: 'R4', bed: 'R4' });
      const { patient } = rayenToPatientData(encounter, REFERENCE);
      const diff = reconcileCensus(
        makeRecord('R4', patient),
        snapshotWithActiveBed('episode-bed-move', 'R1'),
        { reference: REFERENCE }
      );

      expect(diff.pendingAdministrativeDischarges).toHaveLength(0);
      expect(diff.conflicts).toHaveLength(0);
      expect(diff.moves).toEqual([
        expect.objectContaining({
          fromBedId: 'R4',
          toBedId: 'R1',
          source: expect.objectContaining({ encounterId: 'episode-bed-move' }),
        }),
      ]);
    });
  });
});

describe('reconcileCensusUnresolvedLocation', () => {
  const REFERENCE = new Date('2026-07-25T16:00:00Z');

  const encounter: RayenEncounter = {
    encounterId: '111',
    run: '11.111.111-1',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Sintético',
    room: 'H4',
    bed: 'C1',
    admissionDatetime: '2026-07-24T10:00:00-06:00',
  };

  const snapshot = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-07-25T16:00:00Z',
    facilityId: 1342,
    encounters,
    isComplete: true,
  });

  describe('reconcileCensus with a source location it cannot resolve', () => {
    it('says the location stayed unconfirmed, without claiming the bed is foreign or the patient unplaced', () => {
      const { patient } = rayenToPatientData(encounter, REFERENCE);
      const record: DailyRecord = {
        date: '2026-07-25',
        beds: { H4C1: { ...patient, bedId: 'H4C1' } },
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '',
        activeExtraBeds: [],
      };

      // The source omits room and bed for an episode that HHR already has in H4C1.
      const diff = reconcileCensus(
        record,
        snapshot([{ ...encounter, room: undefined, bed: undefined }]),
        {
          reference: REFERENCE,
        }
      );

      const conflict = diff.conflicts.find(entry => entry.source?.encounterId === '111');
      expect(conflict?.bedId).toBeNull();
      expect(conflict?.reason).toContain('quedó sin confirmar');
      expect(conflict?.reason).toContain('Revisa la ubicación del paciente en Gestión de Camas.');
      expect(conflict?.reason).not.toMatch(/no corresponde a ninguna|no ubicó|no se pudo/i);
      expect(record.beds.H4C1?.clinicalEpisodeId).toBe('111');
      expect(diff.moves).toHaveLength(0);
      expect(diff.discharges).toHaveLength(0);
    });
  });
});

describe('reconcileClinicalCribPlacement', () => {
  const REFERENCE = new Date('2026-07-08T12:00:00-06:00');

  const makeRecord = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2026-07-08',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const makeEncounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'MOTHER',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1980-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Control',
    ...overrides,
  });

  const newborn = (): RayenEncounter =>
    makeEncounter({
      encounterId: 'NEWBORN',
      run: '222222222',
      firstGivenName: 'RN de Ana',
      birthDate: '2026-07-08',
      room: 'Cunas',
      bed: 'CH5C1',
      clinicalCribParentBedId: 'H5C1',
    });

  const snapshotOf = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-07-08T20:00:00-06:00',
    facilityId: 1342,
    encounters,
  });

  const seed = (encounter: RayenEncounter): PatientData =>
    rayenToPatientData(encounter, REFERENCE).patient;

  describe('reconcileClinicalCribs placement and retained principals', () => {
    it('carries an existing clinical crib when its principal patient moves', () => {
      const priorMother = makeEncounter({ room: 'H4', bed: 'C1' });
      const movedMother = makeEncounter({ room: 'H5', bed: 'C1' });
      const child = newborn();
      const diff = reconcileCensus(
        makeRecord({
          H4C1: {
            ...seed(priorMother),
            clinicalCrib: { ...seed(child), specialty: Specialty.PEDIATRIA },
          },
        }),
        snapshotOf([movedMother, child]),
        { reference: REFERENCE }
      );

      expect(diff.moves).toEqual([expect.objectContaining({ fromBedId: 'H4C1', toBedId: 'H5C1' })]);
      expect(diff.updates).toHaveLength(0);
      expect(diff.conflicts).toHaveLength(0);
      expect(diff.summary.unchanged).toBe(1);
    });

    it('does not attach a newborn admitted after the preceding night-shift cutoff', () => {
      const mother = makeEncounter();
      const futureNewborn = {
        ...newborn(),
        admissionDatetime: '2026-07-09T09:00:00-06:00',
      };
      const diff = reconcileCensus(
        makeRecord({ H5C1: seed(mother) }),
        snapshotOf([mother, futureNewborn]),
        { reference: REFERENCE }
      );

      expect(diff.updates).toHaveLength(0);
      expect(diff.conflicts).toHaveLength(0);
      expect(diff.summary.unchanged).toBe(1);
    });

    it('accepts a clinically closed principal retained pending administrative discharge', () => {
      const mother = makeEncounter();
      const closedMother = { ...mother, hasMedicalDischarge: true };
      const diff = reconcileCensus(
        makeRecord({ H5C1: seed(mother) }),
        snapshotOf([closedMother, newborn()]),
        { reference: REFERENCE }
      );

      expect(diff.pendingAdministrativeDischarges).toHaveLength(1);
      expect(diff.updates).toEqual([
        expect.objectContaining({
          bedId: 'H5C1',
          changes: expect.arrayContaining([expect.objectContaining({ field: 'clinicalCrib' })]),
        }),
      ]);
      expect(diff.conflicts).toHaveLength(0);
    });

    it('requests RN review when a clinically closed mother is not yet present locally', () => {
      const closedMother = { ...makeEncounter(), hasMedicalDischarge: true };
      const diff = reconcileCensus(makeRecord({}), snapshotOf([closedMother, newborn()]), {
        reference: REFERENCE,
      });

      expect(diff.admissions).toEqual([
        expect.objectContaining({
          bedId: 'H5C1',
          patient: expect.objectContaining({
            clinicalEpisodeId: 'MOTHER',
            clinicalCrib: undefined,
          }),
        }),
      ]);
      expect(diff.conflicts).toEqual(
        expect.arrayContaining([expect.objectContaining({ neonatalAssociationReview: true })])
      );
      expect(diff.neonatalPlacementReviews?.[0].mothers).toEqual([]);
    });

    it('accepts a matched closed principal when Ficha omits its location', () => {
      const mother = makeEncounter();
      const closedWithoutLocation = {
        ...mother,
        room: undefined,
        bed: undefined,
        hasMedicalDischarge: true,
      };
      const diff = reconcileCensus(
        makeRecord({ H5C1: seed(mother) }),
        snapshotOf([closedWithoutLocation, newborn()]),
        { reference: REFERENCE }
      );

      expect(diff.updates).toEqual([
        expect.objectContaining({
          bedId: 'H5C1',
          changes: expect.arrayContaining([expect.objectContaining({ field: 'clinicalCrib' })]),
        }),
      ]);
      expect(diff.conflicts).toHaveLength(0);
    });
  });
});

describe('reconcileClinicalCribReparenting', () => {
  const REFERENCE = new Date('2026-07-08T12:00:00-06:00');
  const makeEncounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'MOTHER',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1980-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Control',
    ...overrides,
  });
  const newborn = (): RayenEncounter =>
    makeEncounter({
      encounterId: 'NEWBORN',
      run: '222222222',
      firstGivenName: 'RN de Ana',
      birthDate: '2026-07-08',
      room: 'Cunas',
      bed: 'CH5C1',
      clinicalCribParentBedId: 'H5C1',
    });
  const seed = (encounter: RayenEncounter): PatientData =>
    rayenToPatientData(encounter, REFERENCE).patient;

  describe('clinical crib reparenting', () => {
    it('reparents an existing crib when principal patients exchange the destination bed', () => {
      const priorMother = makeEncounter({ room: 'H4', bed: 'C1' });
      const movedMother = makeEncounter({ room: 'H5', bed: 'C1' });
      const priorOccupant = makeEncounter({
        encounterId: 'OUTGOING',
        run: '999999999',
        firstGivenName: 'Paciente',
        room: 'H5',
        bed: 'C1',
      });
      const movedOccupant = { ...priorOccupant, room: 'H6', bed: 'C1' };
      const child = newborn();
      const current: DailyRecord = {
        date: '2026-07-08',
        beds: {
          H4C1: seed(priorMother),
          H5C1: {
            ...seed(priorOccupant),
            clinicalCrib: { ...seed(child), handoffNote: 'Dato neonatal local' },
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
        lastUpdated: '',
        activeExtraBeds: [],
      };
      const snapshot: RayenCensusSnapshot = {
        capturedAt: '2026-07-08T20:00:00-06:00',
        facilityId: 1342,
        encounters: [movedMother, movedOccupant, child],
      };
      const diff = reconcileCensus(current, snapshot, { reference: REFERENCE });
      const applied = applyCensusImportDiff(current, diff, {
        idFactory: () => 'movement-id',
        now: REFERENCE,
        syncRunId: 'crib-reparent-sync',
      });

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.updates).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            bedId: 'H6C1',
            changes: [expect.objectContaining({ field: 'clinicalCrib', to: undefined })],
          }),
          expect.objectContaining({
            bedId: 'H5C1',
            changes: [expect.objectContaining({ field: 'clinicalCrib' })],
          }),
        ])
      );
      expect(applied.skipped).toHaveLength(0);
      expect(applied.record.beds.H5C1).toMatchObject({
        clinicalEpisodeId: 'MOTHER',
        clinicalCrib: { clinicalEpisodeId: 'NEWBORN', handoffNote: 'Dato neonatal local' },
      });
      expect(applied.record.beds.H6C1).toMatchObject({ clinicalEpisodeId: 'OUTGOING' });
      expect(applied.record.beds.H6C1.clinicalCrib).toBeUndefined();
    });
  });
});
