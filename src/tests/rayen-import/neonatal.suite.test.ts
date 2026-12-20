import {
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import {
  applyNeonatalReview as apply,
  REVIEWED_AT as at,
  INDEPENDENT_CARE_AT as effectiveAt,
  prepareNeonatalReview as prepare,
  unassociatedNeonatalSources as sources,
} from './neonatalPlacementReview.fixtures';
import { resolveCudyrDailyPlacement } from '@/domain/cudyr/cudyrDailyPlacement';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import { requiresReview } from '@/features/rayen-import/domain/censusReconciliationPredicates';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { assertNeonatalSourceChangesReviewed } from '@/features/rayen-import/domain/reviewedNeonatalSourcePlacement';
import { areRayenStructuralPlansEquivalent } from '@/features/rayen-import/workflow/confirmRayenImport';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it } from 'vitest';

describe('neonatalLegacyAssociationRepair', () => {
  describe('legacy bed-only RN association repair', () => {
    it('recovers a removed RN quietly when the proven mother and source crib coincide', () => {
      const mother = encounter();
      const child = { ...newborn(), run: mother.run };
      const base = { ...recordWith(mother, child), beds: { H5C1: seed(mother) } };
      const diff = reconcileCensus(base, snapshotOf([mother, child]), { reference: REFERENCE });
      expect(requiresReview(diff)).toBe(false);
      expect(diff.neonatalPlacementReviews).toEqual([]);
      expect(diff.updates).toMatchObject([{ bedId: 'H5C1', changes: [{ field: 'clinicalCrib' }] }]);
      const result = applyCensusImportDiff(base, diff, {
        now: new Date('2026-07-08T20:00:00-06:00'),
        idFactory: () => 'recover',
        syncRunId: 'recover',
        actor: 'Nurse',
      });
      expect(result.skipped).toEqual([]);
      expect(result.record.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe(child.encounterId);
    });
    it.each([false, true])(
      'resolves two incorrect existing links independent of selection order: %s',
      reversed => {
        const mother = encounter();
        const other = encounter({
          encounterId: 'OTHER',
          run: '123456785',
          firstGivenName: 'Otra',
          firstFamilyName: 'Madre',
          room: 'R3',
          bed: 'R3',
        });
        const child = { ...newborn(), run: mother.run };
        const second = {
          ...newborn(),
          encounterId: 'SECOND',
          run: other.run,
          firstGivenName: 'RN de Otra',
          firstFamilyName: 'Madre',
          bed: 'CR3',
          clinicalCribParentBedId: 'R3',
        };
        const base = {
          ...recordWith(mother, child),
          beds: {
            H5C1: { ...seed(mother), clinicalCrib: { ...seed(second), bedId: 'H5C1' } },
            R3: { ...seed(other), clinicalCrib: { ...seed(child), bedId: 'R3' } },
          },
        };
        const diff = reconcileCensus(base, snapshotOf([mother, other, child, second]), {
          reference: REFERENCE,
        });
        const choices = [
          {
            episodeId: child.encounterId,
            kind: 'mother' as const,
            bedId: 'H5C1',
            parentEpisodeId: mother.encounterId,
          },
          {
            episodeId: second.encounterId,
            kind: 'mother' as const,
            bedId: 'R3',
            parentEpisodeId: other.encounterId,
          },
        ];
        const reviewed = resolveNeonatalPlacements(
          base,
          diff,
          reversed ? choices.reverse() : choices,
          '2026-07-08T20:00:00-06:00',
          'Nurse'
        );
        const saved = applyCensusImportDiff(base, reviewed, {
          now: REFERENCE,
          syncRunId: 'swap',
          idFactory: () => 'swap',
        }).record;
        expect(saved.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe(child.encounterId);
        expect(saved.beds.R3.clinicalCrib?.clinicalEpisodeId).toBe(second.encounterId);
        expect(saved.discharges).toEqual([]);
        expect(reviewed.conflicts).toEqual([]);
      }
    );
    it('offers an explicit reassociation and releases the former mother slot for her own RN', () => {
      const mother = encounter();
      const other = encounter({
        encounterId: 'OTHER',
        run: '123456785',
        firstGivenName: 'Otra',
        firstFamilyName: 'Madre',
        room: 'R3',
        bed: 'R3',
      });
      const child = { ...newborn(), run: mother.run, firstGivenName: 'RN de Ana Perez' };
      const second = {
        ...newborn(),
        encounterId: 'SECOND',
        run: other.run,
        firstGivenName: 'RN de Otra',
        firstFamilyName: 'Madre',
        bed: 'C-R2',
        clinicalCribParentBedId: 'R2',
      };
      const base = {
        ...recordWith(mother, child),
        beds: {
          H5C1: seed(mother),
          R3: { ...seed(other), clinicalCrib: { ...seed(child), bedId: 'R3' } },
        },
      };
      const snap = snapshotOf([mother, other, child, second]);
      const initial = reconcileCensus(base, snap, { reference: REFERENCE });
      expect(initial.neonatalPlacementReviews?.map(r => r.episodeId)).toEqual([
        'NEWBORN',
        'SECOND',
      ]);
      expect(initial.neonatalPlacementReviews?.[0].mothers).toContainEqual({
        bedId: 'H5C1',
        episodeId: 'MOTHER',
        name: seed(mother).patientName,
      });
      const reviewed = resolveNeonatalPlacements(
        base,
        initial,
        [
          { episodeId: 'SECOND', kind: 'mother', bedId: 'R3', parentEpisodeId: 'OTHER' },
          { episodeId: 'NEWBORN', kind: 'mother', bedId: 'H5C1', parentEpisodeId: 'MOTHER' },
        ],
        '2026-07-08T20:00:00-06:00',
        'Nurse'
      );
      const applied = applyCensusImportDiff(base, reviewed, {
        now: REFERENCE,
        syncRunId: 'repair',
        idFactory: () => 'repair',
      }).record;
      expect(initial.neonatalPlacementReviews?.[1].mothers).toEqual(
        expect.arrayContaining([expect.objectContaining({ bedId: 'R3', episodeId: 'OTHER' })])
      );
      expect(applied.beds.R3.clinicalCrib?.clinicalEpisodeId).toBe('SECOND');
      expect(applied.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
        rut: '',
        bedMode: 'Cuna',
      });
      expect(applied.discharges).toEqual([]);
      const next = reconcileCensus(applied, snap, { reference: REFERENCE });
      expect(requiresReview(next)).toBe(false);
      const final = applyCensusImportDiff(applied, next, {
        now: REFERENCE,
        syncRunId: 'next',
        idFactory: () => 'next',
      }).record;
      expect(final.beds.R3.clinicalCrib?.clinicalEpisodeId).toBe('SECOND');
      expect(final.beds.H5C1.clinicalCrib?.clinicalEpisodeId).toBe('NEWBORN');
      expect(final.discharges).toEqual([]);
    });
  });
});

describe('neonatalPlacementAmbiguity', () => {
  describe('neonatal identity and known-association ambiguity', () => {
    it.each(['mother', 'independent'] as const)(
      'never stores a shared maternal RUN as personal identity after %s review',
      kind => {
        const mother = encounter();
        const other = encounter({
          encounterId: 'OTHER',
          firstGivenName: 'Otra',
          firstFamilyName: 'Madre',
          room: 'R3',
          bed: 'R3',
        });
        const child = { ...newborn(), run: mother.run, firstGivenName: 'RN de Desconocida' };
        const current = {
          ...recordWith(mother, child),
          beds: { H5C1: seed(mother), R3: seed(other) },
        };
        const diff = reconcileCensus(current, snapshotOf([mother, other, child]), {
          reference: REFERENCE,
        });
        expect(diff.neonatalPlacementReviews?.[0].episodeId).toBe('NEWBORN');
        const resolved = resolveNeonatalPlacements(
          current,
          diff,
          [
            {
              episodeId: 'NEWBORN',
              kind,
              bedId: kind === 'mother' ? 'H5C1' : 'NEO1',
              parentEpisodeId: kind === 'mother' ? 'MOTHER' : undefined,
              effectiveAt: kind === 'independent' ? '2026-07-08T14:00:00-06:00' : undefined,
            },
          ],
          at,
          'Nurse'
        );
        const saved = apply(current, resolved);
        const rn = kind === 'mother' ? saved.beds.H5C1.clinicalCrib! : saved.beds.NEO1;
        expect(rn.rut).toBe('');
        expect(rn.identityStatus).toBe('provisional');
        if (kind === 'mother')
          expect(rn.neonatalPlacementDecision?.maternalRut).toBe(seed(mother).rut);
      }
    );
    it('protects an existing independent RN own document when the corrected source shares an ambiguous maternal RUN', () => {
      const mother = encounter();
      const other = encounter({
        encounterId: 'OTHER',
        firstGivenName: 'Otra',
        room: 'R3',
        bed: 'R3',
      });
      const child = {
        ...newborn(),
        run: '222222222',
        room: 'Neo 1',
        bed: 'Neo1',
        clinicalCribParentBedId: undefined,
      };
      const own = seed(child);
      own.neonatalPlacementDecision = {
        clinicalEpisodeId: 'NEWBORN',
        kind: 'independent',
        bedId: 'NEO1',
        effectiveAt: '2026-07-08T14:00:00-06:00',
        reviewedAt: at,
        reviewedBy: 'Nurse',
        sourcePlacementKey: 'H5C1:cuna',
      };
      const current = {
        ...recordWith(mother, child),
        beds: { H5C1: seed(mother), R3: seed(other), NEO1: own },
      };
      const corrected = { ...child, run: mother.run };
      const diff = reconcileCensus(current, snapshotOf([mother, other, corrected]), {
        reference: REFERENCE,
      });
      const saved = apply(current, diff);
      expect(saved.beds.NEO1.rut).toBe(own.rut);
      expect(saved.beds.NEO1.neonatalPlacementDecision?.maternalRut).toBeUndefined();
    });
    it('never offers or associates another hospitalized RN as the mother', () => {
      const source = {
        ...newborn(),
        encounterId: 'INDEPENDENT_RN',
        run: encounter().run,
        firstGivenName: 'RN de Ana',
        room: 'Neo 1',
        bed: 'Neo1',
        clinicalCribParentBedId: undefined,
        administrativeSex: 'Mujer',
      };
      const patient = {
        ...seed(source),
        rut: '22.222.222-2',
        bedId: 'NEO1',
        bedMode: 'Cama' as const,
        neonatalPlacementDecision: {
          clinicalEpisodeId: 'INDEPENDENT_RN',
          kind: 'independent' as const,
          bedId: 'NEO1',
          effectiveAt: '2026-07-08T14:00:00-06:00',
          reviewedAt: at,
          reviewedBy: 'Nurse',
          sourcePlacementKey: 'NEO1:cama',
          maternalRut: encounter().run,
        },
      };
      const child = {
        ...newborn(),
        run: source.run,
        firstGivenName: 'RN de Desconocida',
        bed: 'CNEO1',
        clinicalCribParentBedId: 'NEO1',
      };
      const current = { ...recordWith(encounter(), child), beds: { NEO1: patient } };
      const diff = reconcileCensus(current, snapshotOf([source, child]), { reference: REFERENCE });
      expect(diff.neonatalPlacementReviews?.find(r => r.episodeId === 'NEWBORN')?.mothers).toEqual(
        []
      );
      const saved = apply(current, diff);
      expect(saved.beds.NEO1.clinicalCrib).toBeUndefined();
      expect(saved.beds.NEO1.rut).toBe(patient.rut);
    });
    it.each(['MOTHER', 'OTHER', 'deferred'])(
      'allows a known ambiguous RN to retain, change or defer its mother: %s',
      selected => {
        const mother = encounter();
        const other = encounter({ encounterId: 'OTHER', run: '123456785', room: 'R3', bed: 'R3' });
        const child = { ...newborn(), run: '222222222' };
        const current = {
          ...recordWith(mother, child),
          beds: { ...recordWith(mother, child).beds, R3: seed(other) },
        };
        const diff = reconcileCensus(current, snapshotOf([mother, other, child]), {
          reference: REFERENCE,
        });
        const review = diff.neonatalPlacementReviews!.find(r => r.episodeId === 'NEWBORN')!;
        expect(review.existingKind).toBe('mother');
        expect(review.mothers.map(m => m.episodeId).sort()).toEqual(['MOTHER', 'OTHER']);
        const resolved = resolveNeonatalPlacements(
          current,
          diff,
          [
            {
              episodeId: 'NEWBORN',
              kind: selected === 'deferred' ? 'deferred' : 'mother',
              bedId: selected === 'OTHER' ? 'R3' : selected === 'MOTHER' ? 'H5C1' : '',
              parentEpisodeId: selected === 'deferred' ? undefined : selected,
            },
          ],
          at,
          'Nurse'
        );
        const saved = apply(current, resolved);
        const rn = saved.beds[selected === 'OTHER' ? 'R3' : 'H5C1'].clinicalCrib!;
        expect(rn.clinicalEpisodeId).toBe('NEWBORN');
        expect(rn.rut).toBe(seed(child).rut);
        expect(saved.discharges).toHaveLength(0);
        if (selected === 'OTHER') expect(saved.beds.H5C1.clinicalCrib).toBeUndefined();
        if (selected !== 'deferred') expect(resolved.conflicts).toHaveLength(0);
      }
    );
  });
});

describe('neonatalPlacementConcurrency', () => {
  describe('RN review concurrency protection', () => {
    it.each([false, true])(
      'rejects a newly admitted mother destination that became occupied or blocked (%s)',
      blocked => {
        const { mother, child } = sources();
        const base = { ...recordWith(mother, child), beds: {} };
        const diff = reconcileCensus(base, snapshotOf([mother, child]), { reference: REFERENCE });
        const fresh: DailyRecord = {
          ...base,
          beds: {
            H5C1: {
              ...seed(encounter({ encounterId: 'OTHER' })),
              ...(blocked
                ? { patientName: '', clinicalEpisodeId: undefined, isBlocked: true }
                : {}),
            },
          },
        };
        const before = JSON.stringify(fresh);
        expect(() =>
          resolveNeonatalPlacements(
            fresh,
            diff,
            [
              {
                episodeId: child.encounterId,
                kind: 'mother',
                bedId: 'H5C1',
                parentEpisodeId: mother.encounterId,
              },
            ],
            at,
            'Nurse'
          )
        ).toThrow(/destino.*disponible/);
        expect(JSON.stringify(fresh)).toBe(before);
      }
    );
    it('rejects an unrelated old-bed update instead of dropping it when reassociating an independent RN', () => {
      const { mother, child } = sources();
      const base: DailyRecord = {
        ...recordWith(mother, child),
        beds: { H5C1: seed(mother), NEO1: { ...seed(child), bedId: 'NEO1', bedMode: 'Cama' } },
      };
      const diff = reconcileCensus(base, snapshotOf([mother, child]), { reference: REFERENCE });
      const other = encounter({ encounterId: 'OTHER' });
      diff.updates.push({
        bedId: 'NEO1',
        rut: other.run,
        patientName: 'Synthetic',
        patient: seed(other),
        source: other,
        changes: [{ field: 'isBlocked', from: false, to: true }],
      });
      const before = JSON.stringify(diff);
      expect(() =>
        resolveNeonatalPlacements(
          base,
          diff,
          [
            {
              episodeId: child.encounterId,
              kind: 'mother',
              bedId: 'H5C1',
              parentEpisodeId: mother.encounterId,
            },
          ],
          at,
          'Nurse'
        )
      ).toThrow(/otros cambios/);
      expect(JSON.stringify(diff)).toBe(before);
    });
    it('binds a reviewed source change to its exact source/HHR placement during CAS comparison', () => {
      const diff = createEmptyCensusImportDiff(true);
      diff.neonatalSourceChanges = [
        {
          episodeId: 'RN',
          patientName: 'Synthetic',
          hhrBedId: 'R3',
          sourceBedId: 'C-R2',
          sourceMode: 'Cuna',
          hhrMode: 'Cuna',
        },
      ];
      const changed = {
        ...diff,
        neonatalSourceChanges: [{ ...diff.neonatalSourceChanges[0], sourceBedId: 'C-R4' }],
      };
      assertNeonatalSourceChangesReviewed(diff, ['RN']);
      assertNeonatalSourceChangesReviewed(changed, ['RN']);
      expect(areRayenStructuralPlansEquivalent(diff, changed)).toBe(false);
      expect(areRayenStructuralPlansEquivalent(diff, { ...diff })).toBe(true);
    });
  });
});

describe('neonatalPlacementCudyrEligibility', () => {
  describe('reviewed RN CUDYR eligibility', () => {
    it('offers and accepts the source hospital bed when an already nested RN becomes independent', () => {
      const mother = encounter(),
        child = newborn();
      const current = recordWith(mother, child);
      const independent = {
        ...child,
        room: 'Neo 1',
        bed: 'Neo1',
        clinicalCribParentBedId: undefined,
      };
      const diff = reconcileCensus(current, snapshotOf([mother, independent]), {
        reference: REFERENCE,
      });
      expect(diff.neonatalPlacementReviews?.[0]?.existingKind).toBe('mother');
      expect(diff.neonatalPlacementReviews?.[0]?.unavailableIndependentBeds).not.toContain('NEO1');
      const saved = apply(
        current,
        resolveNeonatalPlacements(
          current,
          diff,
          [{ episodeId: child.encounterId, kind: 'independent', bedId: 'NEO1', effectiveAt }],
          at,
          'Nurse'
        )
      );
      expect(saved.beds.H5C1.clinicalCrib).toBeUndefined();
      expect(saved.beds.NEO1).toMatchObject({
        clinicalEpisodeId: child.encounterId,
        bedMode: 'Cama',
      });
    });
    it('uses reviewed care from its effective instant, without changing earlier nights or creating CUDYR', () => {
      const { record, diff } = prepare();
      const saved = apply(
        record,
        resolveNeonatalPlacements(
          record,
          diff,
          [{ episodeId: 'NEWBORN', kind: 'independent', bedId: 'NEO1', effectiveAt }],
          at,
          'Nurse'
        )
      );
      const decision = saved.beds.NEO1.neonatalPlacementDecision!;
      const resolve = (date: string, careAt = effectiveAt) =>
        resolveCudyrDailyPlacement({
          date,
          clinicalEpisodeId: 'NEWBORN',
          patientName: saved.beds.NEO1.patientName,
          sourcePlacements: [],
          useCensusAdmission: true,
          placements: [
            {
              bedId: 'NEO1',
              section: 'census',
              bedMode: 'Cama',
              neonatalPlacementDecision: { ...decision, effectiveAt: careAt },
            },
          ],
        });
      expect(resolve('2026-07-08').eligibility).toBe('elegible');
      expect(resolve('2026-07-08').contextSource).toBe('hhr_daily');
      expect(resolve('2026-07-08', at).eligibility).toBe('no_elegible');
      expect(resolve('2026-07-07').reason).not.toContain('Ubicación RN confirmada');
      expect(saved.beds.NEO1.cudyr).toBeUndefined();
      expect(saved.beds.NEO1.evaluationScores?.cudyr).toBeUndefined();
    });
  });
});
