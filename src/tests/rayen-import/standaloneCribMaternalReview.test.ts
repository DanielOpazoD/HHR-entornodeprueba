import { describe, expect, it } from 'vitest';
import { EMPTY_PATIENT } from '@/constants/patient';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';

const now = new Date('2026-07-08T20:00:00-06:00');
const mother: RayenEncounter = {
  encounterId: 'synthetic-mother',
  run: '100001314',
  firstGivenName: 'Ana',
  firstFamilyName: 'Perez',
  birthDate: '1980-01-01',
  service: 'AMQI',
  room: 'H5',
  bed: 'C1',
  admissionDatetime: '2026-07-08T10:00:00-06:00',
  diagnosis: 'Diagnóstico materno',
};
const child: RayenEncounter = {
  ...mother,
  encounterId: 'synthetic-newborn',
  firstGivenName: 'RN de Ana',
  birthDate: '2026-07-08',
  room: 'Cunas',
  bed: 'CR3',
  clinicalCribParentBedId: 'R3',
  diagnosis: 'Diagnóstico neonatal',
};
const current = (): DailyRecord => ({
  date: '2026-07-08',
  lastUpdated: '',
  discharges: [],
  transfers: [],
  cma: [],
  activeExtraBeds: [],
  beds: {
    H5C1: rayenToPatientData(mother, now).patient,
    R3: { ...EMPTY_PATIENT, ...rayenToPatientData(child, now).patient, bedMode: 'Cuna' },
  },
});
const plan = (record: DailyRecord, sources = [mother, child]) =>
  reconcileCensus(
    record,
    {
      capturedAt: now.toISOString(),
      facilityId: 1342,
      isComplete: true,
      encounters: sources,
    },
    { reference: now }
  );

describe('standalone crib with a verified hospitalized mother', () => {
  it('defaults to accompanying the identified mother while keeping the operator accountable at confirmation', () => {
    const record = current();
    const diff = plan(record);
    expect(diff.neonatalPlacementReviews?.[0].automaticMother).toEqual({
      bedId: 'H5C1',
      episodeId: mother.encounterId,
    });
    const resolved = resolveNeonatalPlacements(
      record,
      diff,
      [],
      now.toISOString(),
      'Operador sintético'
    );
    const result = applyCensusImportDiff(record, resolved, {
      now,
      idFactory: () => 'unused',
      syncRunId: 'auto',
    });
    expect(result.skipped).toEqual([]);
    expect(result.record.beds.R3.patientName).toBe('');
    expect(result.record.beds.H5C1.clinicalCrib).toMatchObject({
      clinicalEpisodeId: child.encounterId,
      bedMode: 'Cuna',
      neonatalPlacementDecision: {
        parentEpisodeId: mother.encounterId,
        reviewedBy: 'Operador sintético',
      },
    });
  });

  it('retains the exact maternal evidence for the automatic placement plan', () => {
    const diff = plan(current());
    expect(diff.neonatalPlacementReviews).toEqual([
      expect.objectContaining({
        episodeId: child.encounterId,
        existingBedId: 'R3',
        mothers: expect.arrayContaining([
          expect.objectContaining({ bedId: 'H5C1', episodeId: mother.encounterId }),
        ]),
      }),
    ]);
  });

  it('discards a stale manual choice once identity and crib classification prove maternal continuity', () => {
    const record = current();
    const resolved = resolveNeonatalPlacements(
      record,
      plan(record),
      [
        {
          episodeId: child.encounterId,
          kind: 'independent',
          bedId: 'R3',
          effectiveAt: '2026-07-08T12:00:00-06:00',
        },
      ],
      now.toISOString(),
      'Operador sintético'
    );
    const result = applyCensusImportDiff(record, resolved, {
      now,
      idFactory: () => 'unused',
      syncRunId: 'auto',
    });
    expect(result.record.beds.R3.patientName).toBe('');
    expect(result.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe(child.encounterId);
  });

  it('attaches only the reviewed episode, clears its previous representation and preserves neonatal data', () => {
    const record = current();
    record.beds.R3.handoffNoteDayShift = 'Nota neonatal que debe conservarse';
    const diff = plan(record);
    expect(diff.neonatalPlacementReviews).toHaveLength(1);
    const resolved = resolveNeonatalPlacements(
      record,
      diff,
      [
        {
          episodeId: child.encounterId,
          kind: 'mother',
          bedId: 'H5C1',
          parentEpisodeId: mother.encounterId,
        },
      ],
      now.toISOString(),
      'Operador sintético'
    );
    const result = applyCensusImportDiff(record, resolved, {
      now,
      idFactory: () => 'unused',
      syncRunId: 'synthetic',
    });
    expect(result.skipped).toEqual([]);
    expect(result.record.beds.R3.patientName).toBe('');
    expect(result.record.beds.H5C1.clinicalCrib).toMatchObject({
      clinicalEpisodeId: child.encounterId,
      bedMode: 'Cuna',
      rut: '',
      handoffNoteDayShift: 'Nota neonatal que debe conservarse',
    });
    expect(result.record.beds.H5C1.pathology).toBe('Diagnóstico materno');
    expect(result.record.beds.H5C1.clinicalCrib?.pathology).toBe('Diagnóstico neonatal');
    expect(plan(result.record).neonatalPlacementReviews).toEqual([]);
    const caughtUp = { ...child, room: 'Cunas', bed: 'CH5C1', clinicalCribParentBedId: 'H5C1' };
    expect(plan(result.record, [mother, caughtUp]).neonatalPlacementReviews).toEqual([]);
    expect(
      plan(result.record, [
        mother,
        {
          ...caughtUp,
          bed: 'CR2',
          clinicalCribParentBedId: 'R2',
        },
      ]).neonatalPlacementReviews
    ).toHaveLength(1);
  });

  it('preserves an independently hospitalized newborn instead of moving it into its mother crib', () => {
    const record = current();
    record.beds.R3.bedMode = 'Cama';
    const diff = plan(record, [
      mother,
      {
        ...child,
        service: 'AMQI',
        room: 'R3',
        bed: 'R3',
        clinicalCribParentBedId: undefined,
      },
    ]);
    expect(diff.neonatalPlacementReviews ?? []).toEqual([]);
    const result = applyCensusImportDiff(record, diff, {
      now,
      idFactory: () => 'unused',
      syncRunId: 'synthetic',
    });
    expect(result.record.beds.R3).toMatchObject({
      clinicalEpisodeId: child.encounterId,
      bedMode: 'Cama',
    });
    expect(result.record.beds.H5C1.clinicalCrib).toBeUndefined();
  });

  it('keeps a standalone crib when no hospitalized mother can be identified', () => {
    const record = current();
    delete record.beds.H5C1;
    expect(plan(record, [child]).neonatalPlacementReviews).toEqual([]);
  });
});
