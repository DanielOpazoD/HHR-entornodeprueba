import { describe, expect, it } from 'vitest';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconcileCensus, requiresReview } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const REFERENCE = new Date('2026-07-08T12:00:00-06:00');

const makeRecord = (
  beds: Record<string, PatientData>,
  extras: Partial<Pick<DailyRecord, 'discharges' | 'cma' | 'transfers'>> = {}
): DailyRecord => ({
  date: '2026-07-08',
  beds,
  discharges: extras.discharges ?? [],
  transfers: extras.transfers ?? [],
  cma: extras.cma ?? [],
  lastUpdated: '',
  activeExtraBeds: [],
});

/** Minimal HHR discharge record (only the fields reconcile reads for identity). */
const hhrDischarge = (rut: string, episodeId: string): DailyRecord['discharges'][number] =>
  asStoredDailyRecordShape<DailyRecord['discharges'][number]>({
    rut,
    clinicalEpisodeId: episodeId,
  });

const makeEncounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
  encounterId: 'E1',
  run: '100001314',
  firstGivenName: 'Ana',
  firstFamilyName: 'Perez',
  birthDate: '1980-01-01',
  service: 'Área Médico Quirúrgica Indiferenciada',
  room: 'H1',
  bed: 'C2',
  admissionDatetime: '2026-07-08T10:00:00-06:00',
  diagnosis: 'Neumonía',
  ...overrides,
});

const snapshotOf = (encounters: RayenEncounter[], isComplete = false): RayenCensusSnapshot => ({
  capturedAt: '2026-07-08T20:00:00-06:00',
  facilityId: 1342,
  encounters,
  isComplete,
});

/** Seed a current bed from the same mapping the reconciler uses (so it starts "unchanged"). */
const seedBed = (encounter: RayenEncounter, bedIdOverride?: string): [string, PatientData] => {
  const { patient, bedId } = rayenToPatientData(encounter, REFERENCE);
  const key = bedIdOverride ?? bedId ?? '';
  return [key, patient];
};

describe('reconcileCensus', () => {
  it('keeps CMA source provenance in a separate occupied census assignment', () => {
    const diff = reconcileCensus(
      makeRecord({}),
      snapshotOf([
        makeEncounter({ service: 'Área quirúrgica indiferenciada', room: 'CMA R1', bed: 'CMAR1' }),
      ]),
      { reference: REFERENCE }
    );
    expect(diff.admissions).toHaveLength(1);
    expect(diff.admissions[0].isCma).toBe(true); // transient review signal; not a CMA movement
    expect(diff.admissions[0].bedId).toBe('CMA_R1');
  });

  it('keeps a CMA patient in bed when absent from Ficha Médico until administrative confirmation', () => {
    const cma = makeEncounter({
      service: 'Área quirúrgica indiferenciada',
      room: 'CMA R1',
      bed: 'CMAR1',
    });
    const [bedId, patient] = seedBed(cma); // patient.location = "…/CMA R1/CMAR1"
    const diff = reconcileCensus(makeRecord({ [bedId]: patient }), snapshotOf([], true), {
      reference: REFERENCE,
    });
    expect(diff.discharges).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges).toEqual([
      expect.objectContaining({ bedId: 'CMA_R1', signal: 'missing-from-ficha' }),
    ]);
  });

  it('does not infer a plain alta when a non-CMA patient vanishes from a complete census', () => {
    const [bedId, patient] = seedBed(makeEncounter()); // médico-quirúrgica bed, no CMA
    const diff = reconcileCensus(makeRecord({ [bedId]: patient }), snapshotOf([], true), {
      reference: REFERENCE,
    });
    expect(diff.discharges).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges[0]).toMatchObject({
      bedId,
      signal: 'missing-from-ficha',
    });
  });

  it('creates an admission for a Rayen patient absent from the census', () => {
    const diff = reconcileCensus(makeRecord({}), snapshotOf([makeEncounter()]), {
      reference: REFERENCE,
    });
    expect(diff.summary).toMatchObject({ admissions: 1, updates: 0, moves: 0, discharges: 0 });
    expect(diff.admissions[0].bedId).toBe('H1C2');
    expect(diff.admissions[0].patient.patientName).toBe('Ana Perez');
  });

  it('reconciles an occupied Urgencias box instead of reporting an unmapped-bed conflict', () => {
    const diff = reconcileCensus(
      makeRecord({}),
      snapshotOf([
        makeEncounter({
          service: 'Área Médico Quirúrgica Indiferenciada',
          room: 'B1UEA',
          bed: 'B1UEA',
        }),
      ]),
      { reference: REFERENCE }
    );

    expect(diff.admissions).toEqual([expect.objectContaining({ bedId: 'BOX1' })]);
    expect(diff.conflicts).toHaveLength(0);
  });

  it('does not admit a patient admitted AFTER the census day being synced', () => {
    // Syncing the 07-08 census; this patient entered 07-09 → belongs only from 07-09 onward.
    const diff = reconcileCensus(
      makeRecord({}),
      snapshotOf([makeEncounter({ admissionDatetime: '2026-07-09T09:00:00-06:00' })]),
      { reference: REFERENCE }
    );
    expect(diff.admissions).toHaveLength(0);
  });

  it('still admits a patient admitted ON the census day', () => {
    const diff = reconcileCensus(
      makeRecord({}),
      snapshotOf([makeEncounter({ admissionDatetime: '2026-07-08T23:30:00-06:00' })]),
      { reference: REFERENCE }
    );
    expect(diff.admissions).toHaveLength(1);
  });

  it('admits a madrugada patient into the preceding clinical nursing day', () => {
    const diff = reconcileCensus(
      makeRecord({}),
      snapshotOf([makeEncounter({ admissionDatetime: '2026-07-09T03:27:00-06:00' })]),
      { reference: REFERENCE }
    );
    expect(diff.admissions).toHaveLength(1);
  });

  it('reports no change when the census already matches Rayen', () => {
    const [bedId, patient] = seedBed(makeEncounter());
    const diff = reconcileCensus(makeRecord({ [bedId]: patient }), snapshotOf([makeEncounter()]), {
      reference: REFERENCE,
    });
    expect(diff.summary.unchanged).toBe(1);
    expect(diff.updates).toHaveLength(0);
  });

  it('hydrates authoritative episode identity for an otherwise unchanged legacy patient', () => {
    const encounter = makeEncounter({ encounterId: 'CURRENT-EPISODE' });
    const [bedId, patient] = seedBed(encounter);
    const diff = reconcileCensus(
      makeRecord({ [bedId]: { ...patient, clinicalEpisodeId: undefined } }),
      snapshotOf([encounter]),
      { reference: REFERENCE }
    );

    expect(diff.unchangedCount).toBe(0);
    expect(diff.updates).toEqual([
      expect.objectContaining({
        source: expect.objectContaining({ encounterId: 'CURRENT-EPISODE' }),
        changes: expect.arrayContaining([
          expect.objectContaining({ field: 'clinicalEpisodeId', to: 'CURRENT-EPISODE' }),
        ]),
      }),
    ]);
  });

  it('detects an update when a Rayen-sourced field changed', () => {
    const [bedId, patient] = seedBed(makeEncounter());
    const stale = { ...patient, pathology: 'Diagnóstico viejo' };
    const diff = reconcileCensus(
      makeRecord({ [bedId]: stale }),
      snapshotOf([makeEncounter({ diagnosis: 'Neumonía' })]),
      { reference: REFERENCE }
    );
    expect(diff.updates).toHaveLength(1);
    expect(diff.updates[0].changes.map(c => c.field)).toContain('pathology');
  });

  it('cleans a previously persisted missing-surname placeholder on the next sync', () => {
    const encounter = makeEncounter({ secondFamilyName: 'Noinformado' });
    const [bedId, patient] = seedBed(encounter);
    const stale = {
      ...patient,
      patientName: 'Ana Perez Noinformado',
      secondLastName: 'Noinformado',
    };

    const diff = reconcileCensus(makeRecord({ [bedId]: stale }), snapshotOf([encounter]), {
      reference: REFERENCE,
    });

    expect(diff.updates).toHaveLength(1);
    expect(diff.updates[0].changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'patientName', to: 'Ana Perez' }),
        expect.objectContaining({ field: 'secondLastName', to: '' }),
      ])
    );
  });

  it('updates principal diagnosis and CIE-10 together without erasing local coding on lookup failure', () => {
    const coded = makeEncounter({
      diagnosis: 'Neumonía bacteriana',
      diagnosisCode: 'J15.9',
      diagnosisDescription: 'Neumonía bacteriana, no especificada',
    });
    const [bedId, patient] = seedBed(makeEncounter());
    const local = { ...patient, cie10Code: 'A00.0', cie10Description: 'Código local anterior' };

    const codedDiff = reconcileCensus(makeRecord({ [bedId]: local }), snapshotOf([coded]), {
      reference: REFERENCE,
    });
    expect(codedDiff.updates[0].changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'pathology', to: 'Neumonía bacteriana' }),
        expect.objectContaining({ field: 'cie10Code', to: 'J15.9' }),
        expect.objectContaining({
          field: 'cie10Description',
          to: 'Neumonía bacteriana, no especificada',
        }),
      ])
    );

    const unavailableDiff = reconcileCensus(
      makeRecord({ [bedId]: local }),
      snapshotOf([makeEncounter()]),
      { reference: REFERENCE }
    );
    expect(
      unavailableDiff.updates.flatMap(update => update.changes.map(change => change.field))
    ).not.toEqual(expect.arrayContaining(['cie10Code', 'cie10Description']));
  });

  it('detects a move when the Rayen bed differs from the census bed', () => {
    // Same episode currently in H2C1, Rayen now places it in H1C2.
    const [, patient] = seedBed(makeEncounter());
    const diff = reconcileCensus(
      makeRecord({ H2C1: { ...patient, bedId: 'H2C1' } }),
      snapshotOf([makeEncounter({ room: 'H1', bed: 'C2' })]),
      { reference: REFERENCE }
    );
    expect(diff.moves).toHaveLength(1);
    expect(diff.moves[0]).toMatchObject({ fromBedId: 'H2C1', toBedId: 'H1C2' });
  });

  it('keeps a medically-discharged patient in bed pending administrative discharge', () => {
    const [bedId, patient] = seedBed(makeEncounter());
    const diff = reconcileCensus(
      makeRecord({ [bedId]: patient }),
      snapshotOf([makeEncounter({ hasMedicalDischarge: true })]),
      { reference: REFERENCE }
    );
    expect(diff.discharges).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges).toHaveLength(1);
    expect(diff.pendingAdministrativeDischarges[0]).toMatchObject({
      bedId,
      signal: 'clinical-closure',
    });
  });

  it('keeps a medically-discharged CMA patient pending without guessing its final type', () => {
    const cmaEncounter = makeEncounter({
      encounterId: 'ECMA',
      service: 'Área quirúrgica indiferenciada',
      room: 'CMA R1',
      bed: 'CMAR1',
    });
    const [bedId, patient] = seedBed(cmaEncounter); // CMA_R1 remains distinct from R1
    const diff = reconcileCensus(
      makeRecord({ [bedId]: patient }),
      snapshotOf([{ ...cmaEncounter, hasMedicalDischarge: true }]),
      { reference: REFERENCE }
    );
    expect(diff.discharges).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges).toHaveLength(1);
    expect(diff.pendingAdministrativeDischarges[0]).toMatchObject({
      signal: 'clinical-closure',
      bedId: 'CMA_R1',
    });
  });

  it('restores a medically-discharged patient that was deleted from the HHR bed', () => {
    // Patient has alta médica in Rayen but its HHR bed is empty and it is NOT in HHR's
    // discharge records → it was deleted, not nurse-discharged → offer to re-admit.
    const enc = makeEncounter({ room: 'Recuperacion 2', bed: 'R2', hasMedicalDischarge: true });
    const diff = reconcileCensus(makeRecord({}), snapshotOf([enc], true), {
      reference: REFERENCE,
    });
    expect(diff.admissions).toHaveLength(1);
    expect(diff.admissions[0].bedId).toBe('R2');
    expect(diff.discharges).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges).toHaveLength(1);
  });

  it('does not restore a patient already represented by an HHR movement', () => {
    // The patient's statistical movement is already stored, so their absence from the bed is
    // intentional even if Ficha Médico still returns the clinical encounter.
    const enc = makeEncounter({ room: 'Recuperacion 2', bed: 'R2', hasMedicalDischarge: true });
    const diff = reconcileCensus(
      makeRecord({}, { discharges: [hhrDischarge(enc.run, enc.encounterId)] }),
      snapshotOf([enc], true),
      { reference: REFERENCE }
    );
    expect(diff.admissions).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges).toHaveLength(0);
    expect(diff.discharges).toHaveLength(0);
  });

  it('restores a readmitted patient when only an older episode has an HHR movement', () => {
    const encounter = makeEncounter({
      encounterId: 'READMISSION',
      run: '10.000.131-4',
      room: 'Recuperacion 2',
      bed: 'R2',
    });
    const diff = reconcileCensus(
      makeRecord({}, { discharges: [hhrDischarge(encounter.run, 'OLD-EPISODE')] }),
      snapshotOf([encounter], true),
      { reference: REFERENCE }
    );

    expect(diff.admissions).toEqual([
      expect.objectContaining({
        bedId: 'R2',
        patient: expect.objectContaining({ clinicalEpisodeId: 'READMISSION' }),
      }),
    ]);
  });

  it.each([true, false, undefined])(
    'shows both clinical steps after nursing with medical flag %s, pending administration',
    hasMedicalDischarge => {
      const [bedId, patient] = seedBed(makeEncounter());
      const diff = reconcileCensus(
        makeRecord({ [bedId]: patient }),
        snapshotOf([makeEncounter({ hasMedicalDischarge, hasNurseDischarge: true })]),
        { reference: REFERENCE }
      );
      expect(diff.pendingAdministrativeDischarges).toHaveLength(1);
      expect(diff.pendingAdministrativeDischarges[0]).toMatchObject({
        bedId,
        verification: {
          medicalEpicrisis: 'confirmed',
          nursingEpicrisis: 'confirmed',
          hospitalDischarge: 'unknown',
        },
        signal: 'clinical-closure',
      });
      expect(diff.discharges).toHaveLength(0);
      expect(requiresReview(diff)).toBe(true);
    }
  );

  it('restores a deceased clinical encounter when no administrative egreso exists yet', () => {
    const enc = makeEncounter({ room: 'Recuperacion 2', bed: 'R2', isDead: true });
    const diff = reconcileCensus(makeRecord({}), snapshotOf([enc], true), { reference: REFERENCE });
    expect(diff.admissions).toHaveLength(1);
    expect(diff.discharges).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges).toHaveLength(1);
  });

  it('restores an absent patient with nursing closure until the administrative report confirms it', () => {
    const enc = makeEncounter({
      room: 'Recuperacion 2',
      bed: 'R2',
      hasMedicalDischarge: true,
      hasNurseDischarge: true,
    });
    const diff = reconcileCensus(makeRecord({}), snapshotOf([enc], true), { reference: REFERENCE });
    expect(diff.admissions).toHaveLength(1);
    expect(diff.discharges).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges).toHaveLength(1);
  });

  it('NEVER infers a discharge from a partial snapshot (isComplete omitted/false)', () => {
    const [bedId, patient] = seedBed(makeEncounter());
    const diff = reconcileCensus(makeRecord({ [bedId]: patient }), snapshotOf([]), {
      reference: REFERENCE,
    });
    expect(diff.discharges).toHaveLength(0);
    expect(diff.pendingAdministrativeDischarges).toHaveLength(0);
  });

  it('reports a conflict when a new Rayen patient targets an occupied bed', () => {
    const occupant: PatientData = {
      ...EMPTY_PATIENT,
      bedId: 'H1C2',
      patientName: 'Otro Paciente',
      rut: '9.999.999-9',
      clinicalEpisodeId: 'OTHER',
    };
    const incoming = makeEncounter({ encounterId: 'NEW', run: '111111111' });
    const diff = reconcileCensus(makeRecord({ H1C2: occupant }), snapshotOf([incoming]), {
      reference: REFERENCE,
    });
    expect(diff.conflicts).toHaveLength(1);
    expect(diff.conflicts[0].bedId).toBe('H1C2');
    expect(diff.admissions).toHaveLength(0);
  });

  it('reserves a confirmed principal bed against a second snapshot claimant', () => {
    const principal = makeEncounter();
    const [bedId, patient] = seedBed(principal);
    const duplicate = makeEncounter({
      encounterId: 'DUPLICATE',
      run: '111111111',
      firstGivenName: 'Otra',
    });
    const diff = reconcileCensus(
      makeRecord({ [bedId]: patient }),
      snapshotOf([principal, duplicate]),
      { reference: REFERENCE }
    );

    expect(diff.admissions).toHaveLength(0);
    expect(diff.conflicts).toEqual([
      expect.objectContaining({ bedId, code: 'principal-bed-collision' }),
    ]);
  });

  it('holds both incoming MQ episodes in conflict regardless of snapshot order when claiming an empty bed', () => {
    const first = makeEncounter({
      encounterId: 'EP-A',
      run: '111111111',
      firstGivenName: 'Alicia',
    });
    const second = makeEncounter({
      encounterId: 'EP-B',
      run: '222222222',
      firstGivenName: 'Beatriz',
    });

    for (const ordered of [
      [first, second],
      [second, first],
    ]) {
      const diff = reconcileCensus(makeRecord({}), snapshotOf(ordered), { reference: REFERENCE });
      expect(diff.admissions).toEqual([]);
      expect(diff.conflicts).toHaveLength(2);
      expect(diff.conflicts.map(c => c.source?.encounterId).sort()).toEqual(['EP-A', 'EP-B']);
      expect(diff.conflicts.every(c => c.code === 'principal-bed-collision')).toBe(true);
    }
  });

  it('reports a conflict when the Rayen bed cannot be mapped', () => {
    const diff = reconcileCensus(
      makeRecord({}),
      snapshotOf([makeEncounter({ room: 'ZZ', bed: 'QQ' })]),
      { reference: REFERENCE }
    );
    expect(diff.conflicts).toHaveLength(1);
    expect(diff.conflicts[0].bedId).toBeNull();
  });
});

describe('requiresReview (auto-mode safety gate)', () => {
  it('is false for a clean diff (only admissions)', () => {
    const diff = reconcileCensus(makeRecord({}), snapshotOf([makeEncounter()]), {
      reference: REFERENCE,
    });
    expect(requiresReview(diff)).toBe(false);
  });

  it('is true when there are conflicts', () => {
    const occupant: PatientData = {
      ...EMPTY_PATIENT,
      bedId: 'H1C2',
      patientName: 'Otro',
      rut: '9.999.999-9',
      clinicalEpisodeId: 'OTHER',
    };
    const diff = reconcileCensus(
      makeRecord({ H1C2: occupant }),
      snapshotOf([makeEncounter({ encounterId: 'NEW', run: '111111111' })]),
      { reference: REFERENCE }
    );
    expect(requiresReview(diff)).toBe(true);
  });

  it('is true when an administrative discharge is pending', () => {
    const [bedId, patient] = seedBed(makeEncounter());
    const diff = reconcileCensus(makeRecord({ [bedId]: patient }), snapshotOf([], true), {
      reference: REFERENCE,
    });
    expect(requiresReview(diff)).toBe(true);
  });

  it('is true for a clinical closure kept in bed pending administrative confirmation', () => {
    const [bedId, patient] = seedBed(makeEncounter());
    const diff = reconcileCensus(
      makeRecord({ [bedId]: patient }),
      snapshotOf([makeEncounter({ hasMedicalDischarge: true })], true),
      { reference: REFERENCE }
    );
    expect(diff.pendingAdministrativeDischarges).toHaveLength(1);
    expect(requiresReview(diff)).toBe(true);
  });
});

it('respects a reviewed bed for the same episode and day in both sources and keeps its origin unavailable', () => {
  const encounter = makeEncounter();
  const [, patient] = seedBed(encounter);
  const current = makeRecord({
    R1: {
      ...patient,
      bedId: 'R1',
      bedReview: {
        day: '2026-07-08',
        episode: 'E1',
        by: 'Demo',
        actorId: 'A',
        at: REFERENCE.toISOString(),
        runId: 'test',
        evidence: 'x',
        confirmedBedId: 'R1',
      },
    },
  });
  const options = { reference: REFERENCE };
  const second = makeEncounter({ encounterId: 'E2', run: '200000001', room: 'R1', bed: 'R1' });
  for (const snapshot of [
    snapshotOf([encounter, second], true),
    { ...snapshotOf([], true), activeBedAssignments: [{ encounterId: 'E1', bedId: 'H1C2' }] },
  ]) {
    const diff = reconcileCensus(current, snapshot, options);
    expect(diff.moves).toEqual([]);
    expect(diff.admissions).toEqual([]);
    expect(diff.pendingAdministrativeDischarges).toEqual([]);
    expect(diff.reviewedBedDifferences).toEqual([
      { bedId: 'R1', encounterId: 'E1', reportedBedId: 'H1C2' },
    ]);
  }
  current.beds.R1!.bedReview!.day = '2026-07-07';
  expect(reconcileCensus(current, snapshotOf([encounter], true), options).moves).toHaveLength(1);
});

it('auto-clears Cambiar CMA once Eloísa confirms the inpatient bed (same or different regular bed) while still blocking snap-back to CMA', () => {
  const inpatientEncounter = makeEncounter({
    encounterId: 'E-CMA-CONV',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'Habitación 2',
    bed: 'H2C1',
  });
  const [bedId, patient] = seedBed(inpatientEncounter);
  expect(bedId).toBe('H2C1');
  const buildConvertedRecord = () =>
    makeRecord({
      H2C1: {
        ...patient,
        bedId: 'H2C1',
        bedReview: {
          day: '2026-07-08',
          validThrough: '2026-07-08',
          episode: 'E-CMA-CONV',
          by: 'Dr. Prueba',
          actorId: 'u1',
          at: REFERENCE.toISOString(),
          runId: 'preflight',
          evidence: 'cma-overnight-stay',
          confirmedBedId: 'H2C1',
          fromBedId: 'CMA_H2C1',
        },
      },
    });

  // 1) While Eloísa still reports CMA_H2C1, keep patient in H2C1 with alarm active.
  const stillCmaEncounter = makeEncounter({
    encounterId: 'E-CMA-CONV',
    service: 'Área quirúrgica indiferenciada',
    room: 'CMA H2C1',
    bed: 'CMAH2C1',
  });
  const stillCmaDiff = reconcileCensus(
    buildConvertedRecord(),
    snapshotOf([stillCmaEncounter], true),
    {
      reference: REFERENCE,
    }
  );
  expect(stillCmaDiff.moves).toEqual([]);
  expect(stillCmaDiff.confirmedCmaConversionBedIds).toBeUndefined();

  // 2) Same regular bed confirmed in Eloísa (H2C1) -> clears cma-overnight-stay bedReview.
  const sameBedCurrent = buildConvertedRecord();
  const sameBedDiff = reconcileCensus(sameBedCurrent, snapshotOf([inpatientEncounter], true), {
    reference: REFERENCE,
  });
  expect(sameBedDiff.confirmedCmaConversionBedIds).toEqual(['H2C1']);
  expect(requiresReview(sameBedDiff)).toBe(false);
  const sameBedApplied = applyCensusImportDiff(sameBedCurrent, sameBedDiff, {
    idFactory: () => 'id-1',
    now: REFERENCE,
    syncRunId: 'sync-1',
  });
  expect(sameBedApplied.record.beds.H2C1?.bedReview).toBeUndefined();

  // 3) Different regular bed assigned in Gestión de Camas (H3C1) -> moves cleanly and clears alarm.
  const differentRegularEncounter = makeEncounter({
    encounterId: 'E-CMA-CONV',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'Habitación 3',
    bed: 'H3C1',
  });
  const diffBedCurrent = buildConvertedRecord();
  const diffBedDiff = reconcileCensus(
    diffBedCurrent,
    snapshotOf([differentRegularEncounter], true),
    { reference: REFERENCE }
  );
  expect(diffBedDiff.moves).toHaveLength(1);
  expect(diffBedDiff.moves[0]).toMatchObject({ fromBedId: 'H2C1', toBedId: 'H3C1' });
  expect(diffBedDiff.confirmedCmaConversionBedIds).toEqual(['H3C1']);
  const diffBedApplied = applyCensusImportDiff(diffBedCurrent, diffBedDiff, {
    idFactory: () => 'id-2',
    now: REFERENCE,
    syncRunId: 'sync-2',
  });
  expect(diffBedApplied.record.beds.H3C1?.patientName).toBe(patient.patientName);
  expect(diffBedApplied.record.beds.H3C1?.bedReview).toBeUndefined();
});
