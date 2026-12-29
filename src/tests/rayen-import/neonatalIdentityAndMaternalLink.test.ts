import { describe, expect, it } from 'vitest';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';
import {
  extractMaternalNameFromRnLabel,
  isMoreCompleteMaternalRnName,
  isNeonatalPlaceholderName,
} from '@/features/rayen-import/domain/neonatalIdentityPolicy';
import { findPatientErasures } from '@/services/repositories/dailyRecordErasureGuard';
import { PatientDataSchema } from '@/schemas/zod/patient';
import { Specialty } from '@/types/domain/patientClassification';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import { REVIEWED_AT, applyNeonatalReview } from './neonatalPlacementReview.fixtures';

const sync = (current: DailyRecord, encounters: Parameters<typeof snapshotOf>[0]) => {
  const diff = reconcileCensus(current, snapshotOf(encounters), { reference: REFERENCE });
  const applied = applyCensusImportDiff(current, diff, {
    idFactory: () => 'id-1',
    now: REFERENCE,
    syncRunId: 'rn-identity-test',
  });
  return { diff, record: applied.record };
};

describe('neonatal identity policy and maternal linkage (PR 1)', () => {
  it('recognizes neonatal placeholders and maternal RN labels accurately', () => {
    expect(isNeonatalPlaceholderName('')).toBe(true);
    expect(isNeonatalPlaceholderName('NN')).toBe(true);
    expect(isNeonatalPlaceholderName('N.N.')).toBe(true);
    expect(isNeonatalPlaceholderName('Rn')).toBe(true);
    expect(isNeonatalPlaceholderName('Paciente NN')).toBe(true);
    expect(isNeonatalPlaceholderName('RN de Ana Perez')).toBe(false);
    expect(isNeonatalPlaceholderName('Amanda Valladares')).toBe(false);

    expect(extractMaternalNameFromRnLabel('RN de Ana Perez')).toBe('Ana Perez');
    expect(extractMaternalNameFromRnLabel('R.N. de María Soto')).toBe('María Soto');
    expect(extractMaternalNameFromRnLabel('RN de NN')).toBeUndefined();
    expect(isMoreCompleteMaternalRnName('RN de Ana', 'Rn De Ana Perez')).toBe(true);
    expect(isMoreCompleteMaternalRnName('Amanda Valladares', 'Rn De Ana Perez')).toBe(false);
  });

  it('updates NN/RN placeholders in an existing crib to "RN de <Mother>" + maternal RUN on resync and stays idempotent', () => {
    const mother = encounter({ run: '100001314', firstGivenName: 'Ana', firstFamilyName: 'Perez' });
    const initialRn = {
      ...newborn(),
      run: '',
      firstGivenName: 'NN',
      firstFamilyName: '',
      secondLastName: '',
    };
    const current = recordWith(mother, initialRn);
    current.beds.H5C1.clinicalCrib = {
      ...current.beds.H5C1.clinicalCrib!,
      patientName: 'Nn',
      firstName: 'Nn',
      lastName: '',
      secondLastName: '',
      rut: '',
      identityStatus: 'provisional',
      handoffNote: 'Nota clínica del RN',
    };

    const correctedRn = {
      ...newborn(),
      run: mother.run,
      firstGivenName: 'RN de Ana',
      firstFamilyName: 'Perez',
    };

    const first = sync(current, [mother, correctedRn]);
    expect(first.diff.conflicts).toHaveLength(0);
    expect(first.record.beds.H5C1.clinicalCrib).toMatchObject({
      clinicalEpisodeId: correctedRn.encounterId,
      patientName: 'Rn De Ana Perez',
      rut: '',
      identityStatus: 'provisional',
      neonatalMaternalRut: '10.000.131-4',
      handoffNote: 'Nota clínica del RN',
    });

    // Second identical sync must be 100% idempotent (zero updates, zero conflicts).
    const second = sync(first.record, [mother, correctedRn]);
    expect(second.diff.updates).toHaveLength(0);
    expect(second.diff.conflicts).toHaveLength(0);
    expect(second.diff.summary.unchanged).toBe(2);
  });

  it('re-associates an RN originally saved as "RN" once Eloísa updates its name to "RN de <Mother>" (even without RUN)', () => {
    const mother = encounter({ run: '100001314', firstGivenName: 'Ana', firstFamilyName: 'Perez' });
    const initialRn = {
      ...newborn(),
      run: '',
      firstGivenName: 'RN',
      firstFamilyName: '',
    };
    const current = recordWith(mother, initialRn);
    current.beds.H5C1.clinicalCrib = {
      ...current.beds.H5C1.clinicalCrib!,
      patientName: 'Rn',
      firstName: 'Rn',
      lastName: '',
      rut: '',
      identityStatus: 'provisional',
    };

    const correctedByName = {
      ...newborn(),
      run: '',
      firstGivenName: 'RN de Ana',
      firstFamilyName: 'Perez',
    };

    const first = sync(current, [mother, correctedByName]);
    expect(first.diff.conflicts).toHaveLength(0);
    expect(first.record.beds.H5C1.clinicalCrib?.patientName).toBe('Rn De Ana Perez');

    const second = sync(first.record, [mother, correctedByName]);
    expect(second.diff.updates).toHaveLength(0);
    expect(second.diff.conflicts).toHaveLength(0);
  });

  it('automatically derives "RN de <Mother>" when an NN/RN matches its mother via maternal RUN or manual review', () => {
    const mother = encounter({ run: '100001314', firstGivenName: 'Ana', firstFamilyName: 'Perez' });
    const nnWithMotherRun = {
      ...newborn(),
      run: mother.run,
      firstGivenName: 'NN',
      firstFamilyName: '',
    };
    const current: DailyRecord = {
      ...recordWith(mother, nnWithMotherRun),
      beds: { H5C1: seed(mother) },
    };

    const auto = sync(current, [mother, nnWithMotherRun]);
    expect(auto.diff.conflicts).toHaveLength(0);
    expect(auto.record.beds.H5C1.clinicalCrib).toMatchObject({
      patientName: 'RN de Ana Perez',
      rut: '',
      identityStatus: 'provisional',
      neonatalMaternalRut: '10.000.131-4',
    });

    // Idempotent on second sync.
    const autoSecond = sync(auto.record, [mother, nnWithMotherRun]);
    expect(autoSecond.diff.updates).toHaveLength(0);
    expect(autoSecond.diff.conflicts).toHaveLength(0);
  });

  it('requires maternal linkage review for an unnamed NN/RN crib even on an empty physical bed, then names it "RN de <Mother>" and persists maternalName', () => {
    const mother = encounter({
      encounterId: 'MOTHER-R3',
      run: '100001314',
      firstGivenName: 'Camila',
      firstFamilyName: 'Soto',
      room: 'R3',
      bed: 'R3',
    });
    const unnamedCrib = {
      ...newborn(),
      run: '',
      firstGivenName: 'NN',
      firstFamilyName: '',
      bed: 'CH5C1',
      clinicalCribParentBedId: 'H5C1',
    };
    const current: DailyRecord = {
      ...recordWith(mother, unnamedCrib),
      beds: { R3: seed(mother) },
    };

    const preview = reconcileCensus(current, snapshotOf([mother, unnamedCrib]), {
      reference: REFERENCE,
    });
    expect(preview.admissions).toHaveLength(0);
    expect(preview.neonatalPlacementReviews).toHaveLength(1);
    expect(preview.neonatalPlacementReviews?.[0].mothers).toEqual([
      expect.objectContaining({ bedId: 'R3', episodeId: 'MOTHER-R3', name: 'Camila Soto' }),
    ]);

    const resolvedDiff = resolveNeonatalPlacements(
      current,
      preview,
      [
        {
          episodeId: unnamedCrib.encounterId,
          kind: 'mother',
          bedId: 'R3',
          parentEpisodeId: 'MOTHER-R3',
        },
      ],
      REVIEWED_AT,
      'Enfermera Turno'
    );
    const saved = applyNeonatalReview(current, resolvedDiff);
    const crib = saved.beds.R3.clinicalCrib!;
    expect(crib.patientName).toBe('RN de Camila Soto');
    expect(crib.neonatalPlacementDecision).toMatchObject({
      kind: 'mother',
      parentEpisodeId: 'MOTHER-R3',
      maternalName: 'Camila Soto',
      maternalRut: '10.000.131-4',
    });

    // Zod schema preserves maternalName without stripping it.
    const parsed = PatientDataSchema.parse(crib);
    expect(parsed.neonatalPlacementDecision?.maternalName).toBe('Camila Soto');

    // Subsequent identical sync stays unchanged.
    const second = sync(saved, [mother, unnamedCrib]);
    expect(second.diff.updates).toHaveLength(0);
    expect(second.diff.conflicts).toHaveLength(0);
  });

  it('clears a stale invalid folio stored on an independent newborn when maternal RUN arrives and updates NN to "RN de <Mother>"', () => {
    const mother = encounter({ run: '100001314', firstGivenName: 'Ana', firstFamilyName: 'Perez' });
    const independentRn = {
      ...newborn(),
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'Neo 1',
      bed: 'NEO1',
      clinicalCribParentBedId: undefined,
      run: mother.run,
      firstGivenName: 'RN de Ana',
      firstFamilyName: 'Perez',
    };
    const current: DailyRecord = {
      ...recordWith(mother, independentRn),
      beds: {
        H5C1: seed(mother),
        NEO1: {
          ...seed({ ...independentRn, run: '7906953', firstGivenName: 'NN', firstFamilyName: '' }),
          bedId: 'NEO1',
          bedMode: 'Cama',
          patientName: 'Nn',
          rut: '790.695-3',
          identityStatus: 'official',
          specialty: Specialty.PEDIATRIA,
        },
      },
    };

    const result = sync(current, [mother, independentRn]);
    expect(result.record.beds.NEO1).toMatchObject({
      patientName: 'Rn De Ana Perez',
      rut: '',
      identityStatus: 'provisional',
      neonatalMaternalRut: '10.000.131-4',
    });
  });

  it('updates an existing crib with a newly registered own passport and personal name', () => {
    const mother = encounter();
    const provisionalRn = { ...newborn(), run: '', firstGivenName: 'NN', firstFamilyName: '' };
    const current = recordWith(mother, provisionalRn);
    current.beds.H5C1.clinicalCrib = {
      ...current.beds.H5C1.clinicalCrib!,
      patientName: 'Nn',
      rut: '',
      identityStatus: 'provisional',
    };

    const withPassport = {
      ...newborn(),
      run: 'AB1234567',
      firstGivenName: 'Mateo',
      firstFamilyName: 'Perez',
    };

    const result = sync(current, [mother, withPassport]);
    expect(result.record.beds.H5C1.clinicalCrib).toMatchObject({
      patientName: 'Mateo Perez',
      rut: 'AB1234567',
      documentType: 'Pasaporte',
      identityStatus: 'official',
    });
  });

  it('allows an official Eloísa RUN to supersede documentManualOverride on a crib without producing official+empty rut', () => {
    const mother = encounter();
    const officialRn = {
      ...newborn(),
      run: '222222222',
      firstGivenName: 'Lucas',
      firstFamilyName: 'Perez',
    };
    const current = recordWith(mother, officialRn);
    current.beds.H5C1.clinicalCrib = {
      ...current.beds.H5C1.clinicalCrib!,
      patientName: 'RN de Ana',
      rut: '',
      documentType: 'RUT',
      documentManualOverride: true,
      identityStatus: 'provisional',
    };

    const result = sync(current, [mother, officialRn]);
    expect(result.record.beds.H5C1.clinicalCrib).toMatchObject({
      patientName: 'Lucas Perez',
      rut: '22.222.222-2',
      identityStatus: 'official',
    });
    expect(result.record.beds.H5C1.clinicalCrib?.documentManualOverride).toBeUndefined();
  });

  it('explicitly adopts a manual ep_ crib without document, preserves clinical notes, and passes erasure guard', () => {
    const mother = encounter({ run: '100001314', firstGivenName: 'Ana', firstFamilyName: 'Perez' });
    const eloisaRn = {
      ...newborn(),
      encounterId: '987654',
      run: '',
      firstGivenName: 'RN de Ana',
      firstFamilyName: 'Perez',
    };
    const manualCrib = {
      ...seed(eloisaRn),
      clinicalEpisodeId: 'ep_manual_crib_001',
      patientName: 'RN de Ana Perez',
      rut: '',
      identityStatus: 'provisional' as const,
      handoffNote: 'Control glicemia 60 mg/dL',
      specialty: Specialty.PEDIATRIA,
    };
    const current: DailyRecord = {
      ...recordWith(mother, eloisaRn),
      beds: {
        H5C1: { ...seed(mother), clinicalCrib: manualCrib },
      },
    };

    const preview = reconcileCensus(current, snapshotOf([mother, eloisaRn]), {
      reference: REFERENCE,
    });
    expect(preview.neonatalPlacementReviews).toHaveLength(1);
    expect(preview.neonatalPlacementReviews?.[0].mothers[0].occupiedByManualCrib).toEqual({
      episodeId: 'ep_manual_crib_001',
      patientName: 'RN de Ana Perez',
    });

    const resolvedDiff = resolveNeonatalPlacements(
      current,
      preview,
      [
        {
          episodeId: '987654',
          kind: 'mother',
          bedId: 'H5C1',
          parentEpisodeId: mother.encounterId,
        },
      ],
      REVIEWED_AT,
      'Enfermera Turno'
    );
    const saved = applyNeonatalReview(current, resolvedDiff);
    expect(saved.beds.H5C1.clinicalCrib).toMatchObject({
      clinicalEpisodeId: '987654',
      handoffNote: 'Control glicemia 60 mg/dL',
      neonatalPlacementDecision: {
        adoptedManualEpisodeId: 'ep_manual_crib_001',
        parentEpisodeId: mother.encounterId,
        maternalName: 'Ana Perez',
      },
    });
    expect(findPatientErasures(current, saved)).toEqual([]);
  });

  it('clears a stored invalid folio on a nested crib when Eloísa later sends an empty RUN or maternal RUN', () => {
    const mother = encounter({ run: '100001314', firstGivenName: 'Ana', firstFamilyName: 'Perez' });
    const childEmptyRun = { ...newborn(), run: '' };
    const current = recordWith(mother, childEmptyRun);
    current.beds.H5C1.clinicalCrib = {
      ...current.beds.H5C1.clinicalCrib!,
      rut: '790.695-3',
      documentType: 'RUT',
      identityStatus: 'official',
    };

    const synced = sync(current, [mother, childEmptyRun]);
    expect(synced.record.beds.H5C1.clinicalCrib).toMatchObject({
      rut: '',
      identityStatus: 'provisional',
    });
  });

  it('backfills and refreshes maternalName on an existing reviewed crib during an ordinary sync', () => {
    const mother = encounter({
      run: '100001314',
      firstGivenName: 'Ana',
      firstFamilyName: 'Perez',
      secondFamilyName: 'Soto',
    });
    const child = { ...newborn(), run: mother.run };
    const current = recordWith(mother, child);
    current.beds.H5C1.clinicalCrib = {
      ...current.beds.H5C1.clinicalCrib!,
      rut: '',
      identityStatus: 'provisional',
      neonatalMaternalRut: '10.000.131-4',
      neonatalPlacementDecision: {
        clinicalEpisodeId: child.encounterId,
        kind: 'mother',
        bedId: 'H5C1',
        parentEpisodeId: mother.encounterId,
        effectiveAt: REVIEWED_AT,
        reviewedAt: REVIEWED_AT,
        reviewedBy: 'Nurse',
        sourcePlacementKey: 'H5C1:cuna',
        sourceRun: mother.run,
        sourceRunIsMaternal: true,
        maternalRut: '10.000.131-4',
      },
    };

    const first = sync(current, [mother, child]);
    expect(first.record.beds.H5C1.clinicalCrib?.neonatalPlacementDecision?.maternalName).toBe(
      'Ana Perez Soto'
    );

    const second = sync(first.record, [mother, child]);
    expect(second.diff.updates).toHaveLength(0);
    expect(second.diff.conflicts).toHaveLength(0);
  });
});
