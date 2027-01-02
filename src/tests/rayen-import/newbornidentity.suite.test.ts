import { buildVisibleBeds } from '@/tests/support/visibleBeds';
import {
  encounter,
  newborn,
  REFERENCE,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import {
  INDEPENDENT_CARE_AT,
  prepareNeonatalReview,
  REVIEWED_AT,
} from './neonatalPlacementReview.fixtures';
import { BEDS, HOSPITAL_CAPACITY, REGULAR_BEDS } from '@/constants/beds';
import { EMPTY_PATIENT } from '@/constants/patient';
import { cudyrModality } from '@/domain/cudyr/cudyrStatisticalContext';
import { buildCensusBedRows } from '@/features/census/controllers/censusTableViewController';
import { resolveOccupiedBedTraceabilityChain } from '@/features/rayen-import/bedTraceabilityResolver';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { associateClinicalCribsWithMothers } from '@/features/rayen-import/domain/clinicalCribMaternalAssociation';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';
import { isNursingStaffingCollectionContextCurrent } from '@/features/rayen-import/domain/nursingStaffingCollectionContext';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { resolveReportBedId } from '@/features/rayen-import/mapping/resolveReportBed';
import { DailyRecordSchema } from '@/schemas/zod/dailyRecord';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { Specialty } from '@/types/domain/patientClassification';
import { describe, expect, it, vi } from 'vitest';

describe('newbornIdentityComparisons', () => {
  const RUT = '12.345.678-5';

  // Each case reaches the exported resolver with distinct synthetic mother/RN episodes.
  describe.each(['P123456785', '12A3456785'])('neonatal identity collision: %s', passport => {
    const association = (foreignMother: boolean) => {
      const child = { ...newborn(), run: RUT };
      const mother = encounter({ run: foreignMother ? RUT : '100001314' });
      return associateClinicalCribsWithMothers(
        [{ encounter: child, mapped: rayenToPatientData(child, REFERENCE) }],
        () => undefined,
        () => ({
          episodeId: foreignMother ? 'REVIEWED-MOTHER' : mother.encounterId,
          bedId: 'H5C1',
          rut: '10.000.131-4',
          reviewed: true,
          sourceRun: passport,
          sourceRunIsMaternal: true,
        }),
        [{ encounter: mother, mapped: rayenToPatientData(mother, REFERENCE) }]
      )[0];
    };

    it('A107 requires review when a foreign mother matches only the current RUT', () => {
      expect(association(true).maternalAssociationConflict).toBe('ambiguous');
    });

    it('A129 does not mark the current RUT as maternal from a previous passport', () => {
      const result = association(false);
      expect(result.maternalAssociationConflict).toBeUndefined();
      expect(result.usesMaternalRun).toBe(false);
      expect(result.mapped.patient.rut).toBe(RUT);
    });

    it('N182 records maternal source evidence despite multiple mothers when the RN owns a passport', () => {
      const { record: initialRecord, diff } = prepareNeonatalReview();
      const record: DailyRecord = initialRecord;
      record.beds = {
        H5C1: seed(encounter({ run: RUT })),
        R3: { ...seed(encounter({ encounterId: 'OTHER-MOTHER', run: RUT })), bedId: 'R3' },
      };
      const review = diff.neonatalPlacementReviews![0];
      review.source.run = RUT;
      review.patient = { ...review.patient, rut: passport, documentType: 'Pasaporte' };
      const resolved = resolveNeonatalPlacements(
        record,
        diff,
        [
          {
            episodeId: 'NEWBORN',
            kind: 'independent',
            bedId: 'NEO1',
            effectiveAt: INDEPENDENT_CARE_AT,
          },
        ],
        REVIEWED_AT,
        'Synthetic reviewer'
      );
      expect(resolved.admissions[0].patient.neonatalPlacementDecision?.sourceRunIsMaternal).toBe(
        true
      );
      expect(resolved.admissions[0].patient.rut).toBe(passport);
    });

    it('N183 does not attribute a source passport to the selected mother RUT', () => {
      const { record, diff } = prepareNeonatalReview();
      record.beds.H5C1.rut = RUT;
      const review = diff.neonatalPlacementReviews![0];
      review.source.run = passport;
      review.patient = { ...review.patient, rut: passport, documentType: 'Pasaporte' };
      const resolved = resolveNeonatalPlacements(
        record,
        diff,
        [
          {
            episodeId: 'NEWBORN',
            kind: 'mother',
            bedId: 'H5C1',
            parentEpisodeId: 'MOTHER',
          },
        ],
        REVIEWED_AT,
        'Synthetic reviewer'
      );
      const child = resolved.activeClinicalCribs![0].patient;
      expect(child.neonatalPlacementDecision?.sourceRunIsMaternal).toBe(false);
      expect(child.rut).toBe(passport);
    });

    const resolvePreviousPassport = () => {
      const { record: initialRecord, diff } = prepareNeonatalReview();
      const record: DailyRecord = initialRecord;
      const review = diff.neonatalPlacementReviews![0];
      review.source.run = RUT;
      review.patient = {
        ...review.patient,
        rut: RUT,
        identityStatus: 'official',
        bedMode: 'Cama',
        bedId: 'NEO1',
      };
      review.existingBedId = 'NEO1';
      review.existingKind = 'independent';
      record.beds.NEO1 = {
        ...review.patient,
        neonatalPlacementDecision: {
          clinicalEpisodeId: 'NEWBORN',
          kind: 'independent',
          bedId: 'NEO1',
          effectiveAt: INDEPENDENT_CARE_AT,
          reviewedAt: REVIEWED_AT,
          reviewedBy: 'Synthetic reviewer',
          sourceRun: passport,
          sourceRunIsMaternal: true,
        },
      };
      return resolveNeonatalPlacements(
        record,
        diff,
        [
          {
            episodeId: 'NEWBORN',
            kind: 'independent',
            bedId: 'NEO1',
            effectiveAt: INDEPENDENT_CARE_AT,
          },
        ],
        REVIEWED_AT,
        'Synthetic reviewer'
      ).updates.find(u => u.bedId === 'NEO1')!;
    };

    it('N185 does not carry maternal attribution from a prior passport to a current RUT', () => {
      const decision = resolvePreviousPassport().changes.find(
        c => c.field === 'neonatalPlacementDecision'
      );
      expect(decision?.to).toMatchObject({ sourceRun: RUT, sourceRunIsMaternal: false });
    });

    it('N191 preserves the own RUT when only the prior passport was maternal', () => {
      expect(
        resolvePreviousPassport().changes.some(
          c => c.field === 'rut' || c.field === 'identityStatus'
        )
      ).toBe(false);
    });

    it('N192 preserves the newborn passport when the source uses the maternal RUT', () => {
      const { record, diff } = prepareNeonatalReview();
      record.beds.H5C1.rut = RUT;
      const review = diff.neonatalPlacementReviews![0];
      review.source.run = RUT;
      review.patient = {
        ...review.patient,
        rut: passport,
        documentType: 'Pasaporte',
        identityStatus: 'official',
      };
      const resolved = resolveNeonatalPlacements(
        record,
        diff,
        [
          {
            episodeId: 'NEWBORN',
            kind: 'mother',
            bedId: 'H5C1',
            parentEpisodeId: 'MOTHER',
          },
        ],
        REVIEWED_AT,
        'Synthetic reviewer'
      );
      expect(resolved.activeClinicalCribs![0].patient).toMatchObject({
        rut: passport,
        documentType: 'Pasaporte',
        identityStatus: 'official',
      });
    });
  });
});

describe('newbornUnusableRun', () => {
  // Saturday in Rapa Nui: the RN was born a few hours earlier, before any Registro Civil RUN.
  const REFERENCE = new Date('2026-11-07T08:30:00-06:00');

  const mother = (): RayenEncounter => ({
    encounterId: 'MOTHER',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1990-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-11-05T10:00:00-06:00',
    diagnosis: 'Puerperio',
  });

  const newborn = (run: string, birthDate = '2026-11-07'): RayenEncounter => ({
    ...mother(),
    encounterId: 'NEWBORN',
    run,
    firstGivenName: 'RN de Ana',
    birthDate,
    room: 'Cunas',
    bed: 'CH5C1',
    clinicalCribParentBedId: 'H5C1',
    admissionDatetime: '2026-11-07T00:03:00-06:00',
    diagnosis: 'Recién nacido',
  });

  const record = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2026-11-07',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const snapshotOf = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-11-07T08:30:00-06:00',
    facilityId: 1342,
    encounters,
  });

  const seed = (encounter: RayenEncounter): PatientData =>
    rayenToPatientData(encounter, REFERENCE).patient;

  const syncedCrib = (
    current: DailyRecord,
    encounters: RayenEncounter[]
  ): PatientData | undefined =>
    applyCensusImportDiff(
      current,
      reconcileCensus(current, snapshotOf(encounters), { reference: REFERENCE }),
      {
        idFactory: () => 'id',
        now: REFERENCE,
        syncRunId: 'newborn-run',
      }
    ).record.beds.H5C1?.clinicalCrib;

  describe('newborn numbers that cannot be its own RUN', () => {
    it('leaves a delivery-receipt folio out of a newborn admitted at birth', () => {
      const crib = syncedCrib(record({ H5C1: seed(mother()) }), [mother(), newborn('7906953')]);

      expect(crib?.clinicalEpisodeId).toBe('NEWBORN');
      expect(crib?.rut).toBe('');
      expect(crib?.identityStatus).toBe('provisional');
    });

    it('clears a folio a previous sync stored as the newborn RUT', () => {
      const stored = {
        ...seed(newborn('7906953')),
        rut: '790.695-3',
        specialty: Specialty.PEDIATRIA,
      };
      const crib = syncedCrib(record({ H5C1: { ...seed(mother()), clinicalCrib: stored } }), [
        mother(),
        newborn('7906953'),
      ]);

      expect(crib?.rut).toBe('');
      expect(crib?.identityStatus).toBe('provisional');
    });

    it('keeps a passport and a RUN that passes the check', () => {
      expect(
        syncedCrib(record({ H5C1: seed(mother()) }), [mother(), newborn('AB1234567')])?.rut
      ).toBe('AB1234567');
      expect(
        syncedCrib(record({ H5C1: seed(mother()) }), [mother(), newborn('222222222')])?.rut
      ).toBe('22.222.222-2');
    });

    it.each(['12A3456785', '1234567A'])(
      'keeps own non-RUT-letter passport %j under the unified passport rule',
      passport => {
        const ownCrib = syncedCrib(record({ H5C1: seed(mother()) }), [mother(), newborn(passport)]);
        expect(ownCrib).toMatchObject({
          rut: passport,
          documentType: 'Pasaporte',
          identityStatus: 'official',
        });
      }
    );

    it('keeps a RUN the nurse entered in HHR instead of the folio', () => {
      const local = {
        ...seed(newborn('7906953')),
        rut: '11.111.111-1',
        specialty: Specialty.PEDIATRIA,
      };
      expect(
        syncedCrib(record({ H5C1: { ...seed(mother()), clinicalCrib: local } }), [
          mother(),
          newborn('7906953'),
        ])?.rut
      ).toBe('11.111.111-1');
    });
  });
});

describe('nursingStaffingCollectionContext', () => {
  const source = { date: '2026-08-08', lastUpdated: '2026-08-08T10:00:00.000Z' };

  describe('isNursingStaffingCollectionContextCurrent', () => {
    it('accepts the same selected day and census revision', () => {
      expect(isNursingStaffingCollectionContextCurrent(source, source, source.date)).toBe(true);
    });

    it('rejects a revision changed during history collection', () => {
      expect(
        isNursingStaffingCollectionContextCurrent(
          source,
          { ...source, lastUpdated: '2026-08-08T10:01:00.000Z' },
          source.date
        )
      ).toBe(false);
    });

    it('rejects a proposal after navigating to another census day', () => {
      expect(isNursingStaffingCollectionContextCurrent(source, source, '2026-08-09')).toBe(false);
    });
  });
});

describe('operationalBedOccupancy', () => {
  const NOW = new Date('2026-07-24T12:30:00-06:00');
  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: '142040',
    run: '111111111',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Anterior',
    admissionDatetime: '2026-07-23T10:00:00-06:00',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'NEO1',
    bed: 'NEO1',
    ...overrides,
  });
  const patient = (source: RayenEncounter, bedId: string): PatientData => ({
    ...EMPTY_PATIENT,
    bedId,
    clinicalEpisodeId: source.encounterId,
    rut: source.run ?? '',
    patientName: `${source.firstGivenName} ${source.firstFamilyName}`,
    admissionDate: '2026-07-23',
    admissionTime: '10:00',
    handoffNote: `nota-${source.encounterId}`,
  });
  const record = (beds: Record<string, PatientData> = {}): DailyRecord => ({
    date: '2026-07-24',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: '',
  });
  const snapshot = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: NOW.toISOString(),
    facilityId: 1342,
    encounters,
    isComplete: true,
  });
  const plan = (current: DailyRecord, source: RayenCensusSnapshot) =>
    reconcileCensus(current, source, { reference: NOW });
  const apply = (current: DailyRecord, diff: ReturnType<typeof plan>) =>
    applyCensusImportDiff(current, diff, {
      now: NOW,
      idFactory: () => 'test-movement',
      syncRunId: 'operational-test',
    });

  describe('operational census bed occupancy', () => {
    it('holds contradictory bed aliases of one episode instead of duplicating the patient', () => {
      const first = encounter({
        service: 'Área quirúrgica indiferenciada',
        room: 'CMA R1',
        bed: 'CMA R1',
      });
      const second = { ...first, room: 'CMA R2', bed: 'CMA R2' };
      const current = record({ H1C1: patient(first, 'H1C1') });
      const diff = plan(current, snapshot([first, second]));
      expect(diff.conflicts).toContainEqual(
        expect.objectContaining({ code: 'principal-bed-collision' })
      );
      expect(diff.moves).toEqual([]);
      expect(diff.admissions).toEqual([]);
      const result = apply(current, diff);
      expect(result.record.beds.H1C1.handoffNote).toBe('nota-142040');
      expect(
        Object.values(result.record.beds).filter(
          value => value.clinicalEpisodeId === first.encounterId
        )
      ).toHaveLength(1);
    });

    it('holds contradictory aliases of a new episode rather than admitting it twice', () => {
      const first = encounter({
        service: 'Área quirúrgica indiferenciada',
        room: 'CMA R1',
        bed: 'CMA R1',
      });
      const diff = plan(record(), snapshot([first, { ...first, room: 'CMA R2', bed: 'CMA R2' }]));
      expect(diff.admissions).toEqual([]);
      expect(diff.conflicts).toHaveLength(1);
    });

    it.each(['NEO1', 'R1', 'H2C1'])(
      'keeps %s and its CMA occupancy visible without a forced choice',
      bedId => {
        const medical = encounter({ room: bedId, bed: bedId });
        const cma = encounter({
          encounterId: '142041',
          run: '222222222',
          firstFamilyName: 'Ambulatorio',
          service: 'Área quirúrgica indiferenciada',
          room: `CMA ${bedId}`,
          bed: `CMA ${bedId}`,
        });
        const current = record({ [bedId]: patient(medical, bedId) });
        const source = snapshot([cma, medical]);
        const diff = plan(current, source);
        expect(diff.conflicts).toEqual([]);
        const result = apply(current, diff);
        expect(result.skipped).toEqual([]);
        expect(DailyRecordSchema.safeParse(result.record).error?.issues ?? []).toEqual([]);
        expect(result.record.beds[bedId].clinicalEpisodeId).toBe('142040');
        expect(result.record.beds[`CMA_${bedId}`].clinicalEpisodeId).toBe('142041');
        const rows = buildCensusBedRows({
          beds: result.record.beds,
          visibleBeds: buildVisibleBeds({
            allBeds: BEDS,
            activeExtraBeds: result.record.activeExtraBeds ?? [],
          }),
        });
        expect(rows.filter(row => row.kind === 'occupied').map(row => row.bed.name)).toEqual(
          expect.arrayContaining([BEDS.find(bed => bed.id === bedId)?.name, `CMA ${bedId}`])
        );
        expect(HOSPITAL_CAPACITY).toBe(18);
        expect(REGULAR_BEDS).toHaveLength(18);
        expect(cudyrModality({ bedId: `CMA_${bedId}` })).toBe('cma');
        const repeated = plan(result.record, source);
        expect(repeated.admissions).toEqual([]);
        expect(repeated.moves).toEqual([]);
        expect(repeated.conflicts).toEqual([]);
      }
    );

    it('relocates an existing CMA alias without losing notes before placing the medical episode', () => {
      const cma = encounter({
        service: 'Área quirúrgica indiferenciada',
        room: 'CMA NEO1',
        bed: 'CMA NEO1',
      });
      const medical = encounter({
        encounterId: '142042',
        run: '333333333',
        firstFamilyName: 'Medico',
      });
      const current = record({ NEO1: patient(cma, 'NEO1') });
      const result = apply(current, plan(current, snapshot([medical, cma])));
      expect(result.skipped).toEqual([]);
      expect(result.record.beds.CMA_NEO1).toMatchObject({
        clinicalEpisodeId: '142040',
        handoffNote: 'nota-142040',
        bedId: 'CMA_NEO1',
      });
      expect(result.record.beds.NEO1.clinicalEpisodeId).toBe('142042');
      expect(result.record.discharges).toEqual([]);
    });

    it.each([1, 2, 3, 4])(
      'activates and classifies Urgencias B%sUEA using compatible stored IDs',
      number => {
        const bedId = `BOX${number}`;
        const label = `B${number}UEA`;
        const result = apply(
          record(),
          plan(record(), snapshot([encounter({ room: label, bed: label })]))
        );
        expect(result.record.beds[bedId]?.clinicalEpisodeId).toBe('142040');
        expect(DailyRecordSchema.safeParse(result.record).success).toBe(true);
        expect(result.record.activeExtraBeds).toContain(bedId);
        expect(BEDS.find(bed => bed.id === bedId)?.name).toBe(label);
        expect(resolveReportBedId(label)).toBe(bedId);
        expect(cudyrModality({ bedId })).toBe('uea');
      }
    );

    it('checks an exact active assignment before declaring the previous bed occupied', () => {
      const old = encounter({ room: 'H6C1', bed: 'H6C1' });
      const next = encounter({
        encounterId: '142043',
        run: '444444444',
        room: 'H6C1',
        bed: 'H6C1',
      });
      const current = record({ H6C1: patient(old, 'H6C1') });
      const source = {
        ...snapshot([next]),
        activeBedAssignments: [{ encounterId: old.encounterId, bedId: 'B4UEA' }],
      };
      const diff = plan(current, source);
      expect(diff.conflicts).toEqual([]);
      const result = apply(current, diff);
      expect(result.skipped).toEqual([]);
      expect(result.record.beds.BOX4).toMatchObject({
        clinicalEpisodeId: old.encounterId,
        handoffNote: 'nota-142040',
      });
      expect(result.record.beds.H6C1.clinicalEpisodeId).toBe(next.encounterId);
    });

    it.each([false, true])(
      'verifies an active occupant’s prior move even with stale Ficha location (reversed=%s)',
      async reversed => {
        const old = encounter({ room: 'R3', bed: 'R3' });
        const next = encounter({ encounterId: '142044', run: '555555555', room: 'R3', bed: 'R3' });
        const current = record({ R3: patient(old, 'R3') });
        const source = snapshot(reversed ? [old, next] : [next, old]);
        const fetchReport = vi.fn().mockResolvedValue({ base64: 'JVBERg==' });
        const verified = await resolveOccupiedBedTraceabilityChain(
          current,
          source,
          plan(current, source),
          {
            fetchReport,
            extractText: async () =>
              `Flujo del Paciente\nPaciente: Paciente Anterior RUN: 111111111\n23/07/2026 10:00:00 Área Médico Quirúrgica Recuperación 3 Básica R3\n24/07/2026 10:00:00 AMQI Urgencias B4UEA Básica B4UEA`,
          },
          incoming => plan(current, incoming)
        );
        expect(fetchReport).toHaveBeenCalledWith(old.encounterId);
        expect(verified.diff.conflicts).toEqual([]);
        const result = apply(current, verified.diff);
        expect(result.record.beds.BOX4?.clinicalEpisodeId).toBe(old.encounterId);
        expect(result.record.beds.R3?.clinicalEpisodeId).toBe(next.encounterId);
        expect(result.record.discharges).toEqual([]);
      }
    );

    it('does not duplicate a single episode reported under medical and CMA aliases', () => {
      const medical = encounter();
      const cma = {
        ...medical,
        service: 'Área quirúrgica indiferenciada',
        room: 'CMA NEO1',
        bed: 'CMA NEO1',
      };
      const diff = plan(record(), snapshot([cma, medical]));
      const result = apply(record(), diff);
      expect(
        Object.values(result.record.beds).filter(
          value => value.clinicalEpisodeId === medical.encounterId
        )
      ).toHaveLength(1);
      expect(result.record.beds.NEO1?.clinicalEpisodeId).toBe(medical.encounterId);
      expect(diff.conflicts).toEqual([]);
    });

    it('clears the previous UEA modality on a confirmed move into a hospital bed', () => {
      const source = encounter({ room: 'H2C1', bed: 'H2C1' });
      const old = { ...patient(source, 'BOX4'), location: 'AMQI / B4UEA' };
      const current = record({ BOX4: old });
      const result = apply(current, plan(current, snapshot([source])));
      expect(result.record.beds.H2C1.handoffNote).toBe(old.handoffNote);
      expect(cudyrModality({ bedId: 'H2C1', location: result.record.beds.H2C1.location })).toBe(
        'hospitalizacion'
      );
    });
  });
});

describe('neonatal passport identity safeguards', () => {
  it('clears a passport shared with the confirmed mother instead of marking the newborn official', () => {
    const mother = encounter({
      encounterId: 'MOTHER-PASSPORT',
      run: '12A3456785',
      firstGivenName: 'Amalia',
      firstFamilyName: 'Inventada',
    });
    const child = {
      ...newborn(),
      encounterId: 'NEWBORN-MATERNAL-PASSPORT',
      run: '12A3456785',
      firstGivenName: 'RN de Amalia',
      firstFamilyName: 'Inventada',
    };
    const current: DailyRecord = {
      date: '2026-07-08',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      nurses: [],
      activeExtraBeds: [],
    };
    const diff = reconcileCensus(current, snapshotOf([mother, child]), { reference: REFERENCE });
    const saved = applyCensusImportDiff(current, diff, {
      idFactory: () => 'id-passport',
      now: REFERENCE,
      syncRunId: 'run-maternal-passport',
    });
    expect(saved.record.beds.H5C1.rut).toBe('12A3456785');
    expect(saved.record.beds.H5C1.documentType).toBe('Pasaporte');
    expect(saved.record.beds.H5C1.clinicalCrib).toMatchObject({
      clinicalEpisodeId: 'NEWBORN-MATERNAL-PASSPORT',
      rut: '',
      documentType: 'RUT',
      identityStatus: 'provisional',
    });
  });

  it('preserves a lone K passport document on a newborn first import', () => {
    const mother = encounter({
      encounterId: 'MOTHER-RUT',
      run: '123456785',
      firstGivenName: 'Amalia',
      firstFamilyName: 'Inventada',
    });
    const child = {
      ...newborn(),
      encounterId: 'NEWBORN-LONE-K',
      run: 'K',
      firstGivenName: 'RN de Amalia',
      firstFamilyName: 'Inventada',
    };
    const current: DailyRecord = {
      date: '2026-07-08',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      nurses: [],
      activeExtraBeds: [],
    };
    const diff = reconcileCensus(current, snapshotOf([mother, child]), { reference: REFERENCE });
    const saved = applyCensusImportDiff(current, diff, {
      idFactory: () => 'id-k',
      now: REFERENCE,
      syncRunId: 'run-lone-k',
    });
    expect(saved.record.beds.H5C1.clinicalCrib).toMatchObject({
      clinicalEpisodeId: 'NEWBORN-LONE-K',
      rut: 'K',
      documentType: 'Pasaporte',
      identityStatus: 'official',
    });
  });
});
