import { REFERENCE, seed, snapshotOf } from './clinicalCribDischargePromotion.fixtures';
import {
  applyNeonatalReview as apply,
  REVIEWED_AT as at,
  INDEPENDENT_CARE_AT as effectiveAt,
  prepareNeonatalReview,
} from './neonatalPlacementReview.fixtures';
import { EMPTY_PATIENT } from '@/constants/patient';
import { resolveCudyrDailyPlacement } from '@/domain/cudyr/cudyrDailyPlacement';
import { getStatisticalDischarges } from '@/domain/movements/movementTombstonePolicy';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveUndoPatientMovement } from '@/features/census/controllers/patientMovementUndoController';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import type { ApplyContext } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { hasIndependentClinicalCribOutcome } from '@/features/rayen-import/domain/censusDischargeHistory';
import { requiresReview } from '@/features/rayen-import/domain/censusReconciliationPredicates';
import { resolveNeonatalPlacements } from '@/features/rayen-import/domain/neonatalPlacementReview';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { assertNeonatalSourceChangesReviewed } from '@/features/rayen-import/domain/reviewedNeonatalSourcePlacement';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it } from 'vitest';

describe('neonatalSourceCorrection', () => {
  const reviewed = (kind: 'mother' | 'independent') => {
    const { mother, child, record, diff } = prepareNeonatalReview();
    const saved = apply(
      record,
      resolveNeonatalPlacements(
        record,
        diff,
        [
          {
            episodeId: 'NEWBORN',
            kind,
            bedId: kind === 'mother' ? 'H5C1' : 'NEO1',
            parentEpisodeId: kind === 'mother' ? 'MOTHER' : undefined,
            effectiveAt,
          },
        ],
        at,
        'Nurse'
      )
    );
    return { mother, child, saved };
  };
  describe('RN source corrections and later transfers', () => {
    it('acknowledges a matching independent-bed correction and asks again for a later different bed', () => {
      const { mother, child, saved } = reviewed('independent');
      const corrected = {
        ...child,
        room: 'Neo 1',
        bed: 'Neo1',
        clinicalCribParentBedId: undefined,
      };
      const first = reconcileCensus(saved, snapshotOf([mother, corrected]), {
        reference: REFERENCE,
      });
      expect(first.neonatalPlacementReviews).toEqual([]);
      expect(first.neonatalSourceChanges).toBeUndefined();
      expect(first.moves).toHaveLength(0);
      expect(requiresReview(first)).toBe(false);
      const acknowledged = apply(saved, first);
      const again = reconcileCensus(acknowledged, snapshotOf([mother, corrected]), {
        reference: REFERENCE,
      });
      expect(again.updates).toHaveLength(0);
      const moved = { ...corrected, room: 'R3', bed: 'R3' };
      const transfer = reconcileCensus(acknowledged, snapshotOf([mother, moved]), {
        reference: REFERENCE,
      });
      expect(requiresReview(transfer)).toBe(true);
      expect(transfer.neonatalSourceChanges).toMatchObject([
        { episodeId: 'NEWBORN', hhrBedId: 'NEO1', sourceBedId: 'R3' },
      ]);
      expect(() => assertNeonatalSourceChangesReviewed(transfer, [])).toThrow(/ubicación/);
      expect(() => assertNeonatalSourceChangesReviewed(transfer, ['NEWBORN'])).not.toThrow();
      const confirmed = apply(acknowledged, transfer);
      expect(confirmed.beds.R3.neonatalPlacementDecision).toMatchObject({
        kind: 'independent',
        bedId: 'R3',
        effectiveAt,
      });
      const daily = resolveCudyrDailyPlacement({
        date: '2026-07-08',
        patientName: confirmed.beds.R3.patientName,
        clinicalEpisodeId: 'NEWBORN',
        placements: [{ ...confirmed.beds.R3, bedId: 'R3', section: 'census' }],
        sourcePlacements: [
          {
            observedAt: at,
            censusDate: '2026-07-08',
            captureId: 'synthetic',
            placement: {
              clinicalEpisodeId: 'NEWBORN',
              sourceMappingId: 'R3',
              sourceBedId: 'R3',
              sourceBedLabel: 'R3',
              sourceDepartmentId: 'hospital',
              sourceDepartmentLabel: child.service!,
              sourceVersion: '1',
              sourceStartAt: '2026-07-08T19:00:00-06:00',
              sourceEndAt: '',
              currentAssignment: true,
              isDeleted: false,
              bedId: 'R3',
              modality: 'hospitalizacion',
            },
          },
        ],
      });
      expect(daily.hospitalStayAdmissionAt).toBe(effectiveAt);
      expect(daily.eligibility).toBe('elegible');
      expect(confirmed.beds.R3.cudyr).toBeUndefined();
      expect(
        requiresReview(
          reconcileCensus(confirmed, snapshotOf([mother, moved]), { reference: REFERENCE })
        )
      ).toBe(false);
    });
    it.each(['mother', 'independent'] as const)(
      'reviews a later crib source for an independent RN and respects %s choice',
      kind => {
        const { mother, child, saved } = reviewed('independent');
        const corrected = { ...child, bed: 'CR3', clinicalCribParentBedId: 'R3' };
        const diff = reconcileCensus(saved, snapshotOf([mother, corrected]), {
          reference: REFERENCE,
        });
        expect(diff.neonatalPlacementReviews?.[0]).toMatchObject({
          existingBedId: 'NEO1',
          existingKind: 'independent',
        });
        expect(requiresReview(diff)).toBe(true);
        const bedId = kind === 'mother' ? 'H5C1' : 'R3';
        const resolved = resolveNeonatalPlacements(
          saved,
          diff,
          [
            {
              episodeId: child.encounterId,
              kind,
              bedId,
              parentEpisodeId: kind === 'mother' ? mother.encounterId : undefined,
              effectiveAt,
            },
          ],
          at,
          'Nurse'
        );
        const confirmed = apply(saved, resolved);
        expect(confirmed.beds.NEO1?.patientName || '').toBe('');
        expect(
          kind === 'mother'
            ? confirmed.beds.H5C1.clinicalCrib?.clinicalEpisodeId
            : confirmed.beds.R3.clinicalEpisodeId
        ).toBe(child.encounterId);
        expect(confirmed.discharges).toHaveLength(0);
        expect(
          requiresReview(
            reconcileCensus(confirmed, snapshotOf([mother, corrected]), { reference: REFERENCE })
          )
        ).toBe(false);
      }
    );
    it.each([false, true])(
      'keeps the RN personal identity when the maternal lookup was previously known: %s',
      alreadyKnown => {
        const { mother, child, saved } = reviewed('independent');
        if (alreadyKnown) saved.beds.NEO1.neonatalPlacementDecision!.maternalRut = seed(mother).rut;
        const corrected = {
          ...child,
          run: mother.run,
          room: 'Neo 1',
          bed: 'Neo1',
          clinicalCribParentBedId: undefined,
        };
        const diff = reconcileCensus(saved, snapshotOf([mother, corrected]), {
          reference: REFERENCE,
        });
        expect(diff.neonatalPlacementReviews).toEqual([]);
        expect(diff.neonatalSourceChanges).toBeUndefined();
        const correctedRecord = apply(saved, diff);
        expect(correctedRecord.beds.NEO1.rut).toBe(seed(child).rut);
        expect(correctedRecord.beds.NEO1.neonatalPlacementDecision?.maternalRut).toBe(
          seed(mother).rut
        );
      }
    );
    it('keeps a known mother when the corrected crib matches, but prompts for another source location', () => {
      const { mother, child, saved } = reviewed('mother');
      const corrected = reconcileCensus(saved, snapshotOf([mother, child]), {
        reference: REFERENCE,
      });
      expect(requiresReview(corrected)).toBe(false);
      const changed = { ...child, bed: 'CR3', clinicalCribParentBedId: 'R3' };
      const next = reconcileCensus(saved, snapshotOf([mother, changed]), { reference: REFERENCE });
      expect(requiresReview(next)).toBe(true);
      expect(next.neonatalPlacementReviews?.[0].episodeId).toBe(child.encounterId);
      const retained = apply(
        saved,
        resolveNeonatalPlacements(
          saved,
          next,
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
      );
      expect(
        requiresReview(
          reconcileCensus(retained, snapshotOf([mother, changed]), { reference: REFERENCE })
        )
      ).toBe(false);
      expect(next.admissions).toHaveLength(0);
    });
    it('requires an explicit care decision to move a known nested RN into an independent bed without duplication', () => {
      const { mother, child, saved } = reviewed('mother');
      const moved = { ...child, room: 'Neo 1', bed: 'Neo1', clinicalCribParentBedId: undefined };
      const diff = reconcileCensus(saved, snapshotOf([mother, moved]), { reference: REFERENCE });
      expect(diff.admissions).toHaveLength(0);
      expect(diff.neonatalPlacementReviews?.[0]).toMatchObject({
        existingKind: 'mother',
        existingBedId: 'H5C1',
      });
      const resolved = resolveNeonatalPlacements(
        saved,
        diff,
        [{ episodeId: 'NEWBORN', kind: 'independent', bedId: 'NEO1', effectiveAt }],
        at,
        'Nurse'
      );
      expect(resolved.conflicts).toHaveLength(0);
      const confirmed = apply(saved, resolved);
      expect(confirmed.beds.H5C1.clinicalCrib).toBeUndefined();
      expect(confirmed.beds.NEO1).toMatchObject({ clinicalEpisodeId: 'NEWBORN', bedMode: 'Cama' });
      expect(confirmed.discharges).toHaveLength(0);
      expect(
        requiresReview(
          reconcileCensus(confirmed, snapshotOf([mother, moved]), { reference: REFERENCE })
        )
      ).toBe(false);
    });
  });
});

describe('newbornDischargeIdempotency', () => {
  const NOW = new Date(2026, 6, 8, 15, 30, 0);

  const makeCtx = (): ApplyContext => {
    let n = 0;
    return {
      idFactory: () => `id-${++n}`,
      now: NOW,
      actor: 'Enfermera Rayen',
      syncRunId: 'sync-run-1',
    };
  };

  const makeRecord = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2026-07-08',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const makeDiff = (over: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
    ...over,
  });

  describe('newborn discharge idempotency', () => {
    it.each(['222222222', '111111111'])(
      'records a reported newborn departure only once alongside the maternal discharge (RN RUN %s)',
      newbornRun => {
        const crib = {
          ...EMPTY_PATIENT,
          bedId: 'H6C1',
          bedMode: 'Cuna' as const,
          patientName: 'RN sintético',
          rut: newbornRun,
          clinicalEpisodeId: 'synthetic-newborn',
          admissionDate: '2026-07-07',
          admissionTime: '10:00',
          pathology: 'Diagnóstico sintético RN',
        };
        const mother = {
          ...EMPTY_PATIENT,
          bedId: 'H6C1',
          patientName: 'Madre sintética',
          rut: '111111111',
          clinicalEpisodeId: 'synthetic-mother',
          admissionDate: '2026-07-07',
          clinicalCrib: crib,
        };
        const current = makeRecord({ H6C1: mother });
        const original = structuredClone(current);
        const diff = makeDiff({
          discharges: [
            {
              bedId: 'H6C1',
              rut: mother.rut,
              patientName: mother.patientName,
              kind: 'alta',
              status: 'Vivo',
              reason: 'administrative-discharge',
              encounterId: mother.clinicalEpisodeId,
              correctedDay: current.date,
              correctedTime: '11:00',
              associatedClinicalCrib: {
                clinicalEpisodeId: crib.clinicalEpisodeId,
                patientName: crib.patientName,
                rut: crib.rut,
              },
            },
          ],
          reportEgresos: [
            {
              run: crib.rut,
              patientName: crib.patientName,
              encounterId: crib.clinicalEpisodeId,
              bedLabel: 'Cuna H6C1',
              diagnostico: 'Diagnóstico oficial RN',
              kind: 'alta',
              status: 'Vivo',
              fromClinicalCrib: true,
              destino: 'Domicilio',
              fechaEgreso: '08-07-2026 13:21',
              correctedDay: current.date,
              correctedTime: '11:21',
            },
          ],
        });
        const result = applyCensusImportDiff(current, diff, makeCtx());
        expect(result.record.discharges).toHaveLength(2);
        const newbornRows = result.record.discharges.filter(
          row => row.clinicalEpisodeId === crib.clinicalEpisodeId
        );
        expect(newbornRows).toHaveLength(1);
        expect(newbornRows[0]).toMatchObject({
          isNested: true,
          time: '11:21',
          bedId: 'H6C1',
          admissionDate: crib.admissionDate,
          diagnosis: 'Diagnóstico oficial RN',
          originalData: { clinicalEpisodeId: crib.clinicalEpisodeId, pathology: crib.pathology },
        });
        expect(
          applyCensusImportDiff(
            current,
            { ...diff, reportEgresos: [...diff.reportEgresos!, ...diff.reportEgresos!] },
            makeCtx()
          ).record.discharges
        ).toEqual(result.record.discharges);
        const blankReportDiagnosis = applyCensusImportDiff(
          current,
          {
            ...diff,
            reportEgresos: diff.reportEgresos!.map(row => ({ ...row, diagnostico: '  ' })),
          },
          makeCtx()
        );
        expect(
          blankReportDiagnosis.record.discharges.find(
            row => row.clinicalEpisodeId === crib.clinicalEpisodeId
          )?.diagnosis
        ).toBe(crib.pathology);
        const alreadyRecordedNewborn = { ...newbornRows[0], id: 'persisted-newborn' };
        const concurrentlyUpdated = applyCensusImportDiff(
          { ...current, discharges: [alreadyRecordedNewborn] },
          diff,
          makeCtx()
        );
        expect(concurrentlyUpdated.record.discharges).toHaveLength(2);
        expect(
          concurrentlyUpdated.record.discharges.filter(
            row => row.clinicalEpisodeId === crib.clinicalEpisodeId
          )
        ).toEqual([alreadyRecordedNewborn]);
        expect(
          concurrentlyUpdated.record.discharges.find(
            row => row.clinicalEpisodeId === mother.clinicalEpisodeId
          )?.originalData?.clinicalCrib
        ).toBeUndefined();
        expect(getStatisticalDischarges(result.record.discharges)).toHaveLength(1);
        expect(
          result.record.discharges.find(row => row.clinicalEpisodeId === mother.clinicalEpisodeId)
            ?.originalData?.clinicalCrib
        ).toBeUndefined();
        expect(result.record.beds.H6C1).toEqual(createEmptyPatient('H6C1'));
        expect(current).toEqual(original);
        const motherRow = result.record.discharges.find(
          row => row.clinicalEpisodeId === mother.clinicalEpisodeId
        )!;
        const restoredMother = resolveUndoPatientMovement({
          bedData: createEmptyPatient('H6C1'),
          bedId: 'H6C1',
          originalData: motherRow.originalData,
          createEmptyPatient,
        });
        expect(restoredMother.ok).toBe(true);
        if (restoredMother.ok) {
          const restoredCrib = resolveUndoPatientMovement({
            bedData: restoredMother.value.updatedBed,
            bedId: 'H6C1',
            isNested: true,
            originalData: newbornRows[0].originalData,
            createEmptyPatient,
          });
          expect(restoredCrib.ok).toBe(true);
          if (restoredCrib.ok)
            expect(restoredCrib.value.updatedBed.clinicalCrib?.clinicalEpisodeId).toBe(
              crib.clinicalEpisodeId
            );
        }
        expect(applyCensusImportDiff(result.record, diff, makeCtx()).record.discharges).toEqual(
          result.record.discharges
        );
      }
    );
  });
});

describe('newbornDischargeReportPrecedence', () => {
  const makeRecord = (
    beds: DailyRecord['beds'] = {},
    movements: Partial<Pick<DailyRecord, 'discharges' | 'transfers' | 'cma'>> = {}
  ): DailyRecord => ({
    date: '2026-07-14',
    beds,
    discharges: movements.discharges ?? [],
    transfers: movements.transfers ?? [],
    cma: movements.cma ?? [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const makeDiff = (over: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
    admissions: [],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 0,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
    ...over,
  });

  const row = (over: Partial<EgresoReportRow>): EgresoReportRow => ({
    run: '',
    patientName: '',
    bedLabel: '',
    servicio: '',
    edad: '',
    destino: '',
    motivo: '',
    fechaEgreso: '14-07-2026  12:00',
    ...over,
  });

  describe('newborn discharge report precedence', () => {
    it.each([
      ['mother first', false, false],
      ['newborn first', true, false],
      ['shared RUN, mother first', false, true],
      ['shared RUN, newborn first', true, true],
    ] as const)(
      'does not infer a second newborn discharge when its own report exists (%s)',
      (_label, reverse, sharedRun) => {
        const crib = {
          ...EMPTY_PATIENT,
          bedId: 'H6C1',
          bedMode: 'Cuna' as const,
          patientName: 'RN sintético',
          rut: sharedRun ? '111111111' : '222222222',
          clinicalEpisodeId: 'synthetic-newborn',
          admissionDate: '2026-07-13',
          admissionTime: '10:00',
        };
        const mother = {
          ...EMPTY_PATIENT,
          bedId: 'H6C1',
          patientName: 'Madre sintética',
          rut: '111111111',
          clinicalEpisodeId: 'synthetic-mother',
          admissionDate: '2026-07-13',
          admissionTime: '09:00',
          clinicalCrib: crib,
        };
        const current = makeRecord({ H6C1: mother });
        const rows = [
          row({
            run: mother.rut,
            patientName: mother.patientName,
            encounterId: mother.clinicalEpisodeId,
            bedLabel: 'H6C1',
            destino: 'Domicilio',
            correctedDay: current.date,
            correctedTime: '11:00',
          }),
          row({
            run: crib.rut,
            patientName: crib.patientName,
            encounterId: crib.clinicalEpisodeId,
            bedLabel: 'Cuna H6C1',
            destino: 'Domicilio',
            correctedDay: current.date,
            correctedTime: '11:21',
          }),
        ];
        const diff = applyEgresoReport(
          makeDiff({ snapshotComplete: true }),
          reverse ? rows.reverse() : rows,
          current
        );
        expect(diff.discharges).toHaveLength(1);
        expect(diff.discharges[0].associatedClinicalCrib).toBeUndefined();
        expect(diff.reportEgresos).toHaveLength(1);
        expect(diff.reportEgresos?.[0]).toMatchObject({
          encounterId: crib.clinicalEpisodeId,
          fromClinicalCrib: true,
        });
        const result = applyCensusImportDiff(current, diff, {
          idFactory: (() => {
            let id = 0;
            return () => `synthetic-${++id}`;
          })(),
          syncRunId: 'synthetic-run',
          now: new Date('2026-07-14T18:00:00Z'),
        });
        expect(result.record.discharges).toHaveLength(2);
        expect(
          result.record.discharges.filter(item => item.clinicalEpisodeId === crib.clinicalEpisodeId)
        ).toHaveLength(1);
        expect(result.record.discharges.filter(item => !item.isNested)).toHaveLength(1);
      }
    );
    it('suppresses the maternal snapshot for outcomes on or before this census day, but not future days', () => {
      const current = makeRecord();
      const crib = { ...EMPTY_PATIENT, bedId: 'H6C1', clinicalEpisodeId: 'rn-episode' };
      const report = {
        encounterId: 'rn-episode',
        run: '',
        patientName: 'RN sintético',
        bedLabel: 'Cuna H6C1',
        destino: 'Domicilio',
        fechaEgreso: '14-07-2026 11:21',
        kind: 'alta' as const,
        status: 'Vivo' as const,
        fromClinicalCrib: true,
      };
      expect(
        hasIndependentClinicalCribOutcome(
          current,
          [{ ...report, correctedDay: '2026-07-15' }],
          crib
        )
      ).toBe(false);
      for (const correctedDay of ['2026-07-13', current.date]) {
        expect(
          hasIndependentClinicalCribOutcome(current, [{ ...report, correctedDay }], crib)
        ).toBe(true);
      }
    });
  });
});
