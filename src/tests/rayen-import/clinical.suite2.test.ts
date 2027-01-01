import { createDependencies } from './applyClinicalEnrichmentBatch.fixtures';
import {
  apply,
  dischargeRow,
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import { repairRecord } from './clinicalCribDischargeRepairs.fixtures';
import {
  getActiveDischarges,
  getStatisticalDischarges,
} from '@/domain/movements/movementTombstonePolicy';
import type { ClinicalFillPatchOperation } from '@/features/rayen-import/contracts/clinicalFillContracts';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import {
  CLINICAL_BATCH_TRANSPORT_RETRY_DELAY_MS,
  persistClinicalBatch,
} from '@/features/rayen-import/workflow/clinicalBatchPersistence';
import {
  applyClinicalCribDischargeRepairs,
  planClinicalCribDischargeRepairs,
} from '@/features/rayen-import/domain/clinicalCribDischargeRepairs';
import { hasApplicableCensusChanges } from '@/features/rayen-import/domain/rayenPreviewClosePolicy';
import { buildRayenSyncCoverage } from '@/features/rayen-import/workflow/rayenSyncHistory';
import { reconcileCensus, requiresReview } from '@/features/rayen-import/domain/reconcileCensus';
import { applyClinicalFillBatch } from '@/features/rayen-import/workflow/applyClinicalEnrichmentBatch';
import { areRayenStructuralPlansEquivalent } from '@/features/rayen-import/workflow/confirmRayenImport';
import { canSyncWithoutMovementConfirmation } from '@/features/rayen-import/workflow/rayenSnapshotPlanningDecision';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { DischargeDataSchema } from '@/schemas/zod/movements';
import { mergeMovementArrayById } from '@/services/repositories/conflictResolutionMovementMergePolicy';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeData } from '@/types/domain/movements';
import { describe, expect, it, vi } from 'vitest';

describe('clinicalBatchTransportRetry', () => {
  const record = (heartRate = 70, revision = 1): DailyRecord =>
    asStoredDailyRecordShape({
      date: '2026-11-06',
      lastUpdated: `2026-11-06T10:00:0${revision}.000Z`,
      meta: { revision },
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'PACIENTE SINTÉTICO',
          rut: '12.345.678-5',
          clinicalEpisodeId: 'episode-1',
          specialty: 'Otro',
          vitalSigns: { heartRate },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });

  const operations: ClinicalFillPatchOperation[] = [
    {
      target: { censusDate: '2026-11-06', bedId: 'R1', clinicalEpisodeId: 'episode-1' },
      patch: { 'beds.R1.vitalSigns': { heartRate: 82 } },
      clinicalFieldCount: 1,
    },
  ];

  /** The real strategy, rebase and payload; only the reads, the call and the clock are substituted. */
  const setup = () => {
    const deps = createDependencies();
    deps.refreshRecord.mockResolvedValue(record());
    const persistBatch = (batch: ClinicalFillPatchOperation[]) =>
      applyClinicalFillBatch({
        record: record(),
        runId: 'run-transport',
        refreshRecord: deps.refreshRecord,
        operations: batch,
        invoke: deps.invoke,
        createMutationId: deps.createMutationId,
      });
    const recordRetries = vi.fn();
    const wait = vi.fn(async (_ms: number, _signal?: AbortSignal): Promise<void> => undefined);
    const persist = (signal?: AbortSignal) =>
      persistClinicalBatch({
        operations,
        persist: persistBatch,
        applyWithMetrics: operation => operation(),
        recordRetries,
        recordPersistenceEvidence: vi.fn(),
        signal,
        wait,
      });
    return { ...deps, persist, recordRetries, wait };
  };

  describe('clinical batch after a failure that got no answer', () => {
    it('re-reads the census once and saves when the first read of the write turn failed', async () => {
      const deps = setup();
      deps.refreshRecord.mockRejectedValueOnce(
        Object.assign(new Error('Failed to get document from server.'), { code: 'unavailable' })
      );

      const result = await deps.persist();

      expect(result).toEqual(expect.objectContaining({ patched: 1, errors: [] }));
      // The failed read, the read of the second attempt and the refresh after the commit.
      expect(deps.refreshRecord).toHaveBeenCalledTimes(3);
      expect(deps.invoke).toHaveBeenCalledOnce();
      expect(deps.wait).toHaveBeenCalledWith(CLINICAL_BATCH_TRANSPORT_RETRY_DELAY_MS, undefined);
      expect(deps.recordRetries).toHaveBeenCalledWith(1);
    });

    it('repeats a call that failed in the browser before the server answered', async () => {
      const deps = setup();
      deps.invoke.mockRejectedValueOnce(new TypeError('Failed to fetch'));

      const result = await deps.persist();

      expect(result.errors).toEqual([]);
      expect(deps.invoke).toHaveBeenCalledTimes(2);
    });

    it('does not repeat a server answer: it is final and keeps its cause', async () => {
      const deps = setup();
      deps.invoke.mockRejectedValue(
        Object.assign(new Error('permission denied'), { code: 'functions/permission-denied' })
      );

      const result = await deps.persist();

      expect(deps.invoke).toHaveBeenCalledOnce();
      expect(deps.wait).not.toHaveBeenCalled();
      expect(result.errors).toEqual([
        expect.objectContaining({
          source: 'patch',
          reason: 'write_failed',
          cause: 'permission_denied',
        }),
      ]);
    });

    it('does not repeat a batch that is stale against the census', async () => {
      const deps = setup();
      deps.refreshRecord.mockResolvedValue(record(75, 2));

      const result = await deps.persist();

      expect(deps.refreshRecord).toHaveBeenCalledOnce();
      expect(deps.invoke).not.toHaveBeenCalled();
      // The history names the guard that refused it instead of «unexpected».
      expect(result.errors).toEqual([
        expect.objectContaining({ bedId: 'R1', source: 'patch', cause: 'batch_field_changed' }),
      ]);
    });

    it('stops without a second attempt once the run is cancelled', async () => {
      const deps = setup();
      const controller = new AbortController();
      deps.refreshRecord.mockRejectedValue(new TypeError('Failed to fetch'));
      deps.wait.mockImplementation(async () => controller.abort());

      const result = await deps.persist(controller.signal);

      expect(deps.refreshRecord).toHaveBeenCalledOnce();
      expect(result.errors).toEqual([expect.objectContaining({ cause: 'source_unavailable' })]);
    });

    it('keeps the bounded cause of a write that still failed in the history', () => {
      const coverage = buildRayenSyncCoverage(
        1,
        [
          {
            bedId: 'R1',
            clinicalEpisodeId: 'episode-1',
            source: 'patch',
            reason: 'write_failed',
            cause: 'source_unavailable',
            message: 'Failed to fetch',
          },
        ],
        '2026-11-06T20:30:54.701Z',
        record()
      );
      expect(coverage.issues).toEqual([
        expect.objectContaining({ reason: 'write_failed', cause: 'source_unavailable' }),
      ]);
      expect(JSON.stringify(coverage)).not.toContain('Failed to fetch');
    });
  });
});

describe('clinicalCribDischargeLifecycle', () => {
  describe('clinical crib discharge lifecycle', () => {
    it('clears only the nested newborn when its administrative discharge is confirmed', () => {
      const mother = encounter();
      const child = newborn();
      const closedChild = { ...child, hasMedicalDischarge: true };
      const current = recordWith(mother, child);
      const { enriched, applied } = apply(current, [dischargeRow(child)], [mother, closedChild]);

      expect(enriched.pendingAdministrativeDischarges).toHaveLength(0);
      expect(enriched.summary.unchanged).toBe(1);
      expect(enriched.updates).toEqual([
        expect.objectContaining({
          bedId: 'H5C1',
          rut: seed(child).rut,
          changes: [expect.objectContaining({ field: 'clinicalCrib', to: undefined })],
        }),
      ]);
      expect(enriched.reportEgresos).toEqual([
        expect.objectContaining({ encounterId: 'NEWBORN', run: '' }),
      ]);
      expect(applied.skipped).toHaveLength(0);
      expect(applied.record.beds.H5C1).toMatchObject({ clinicalEpisodeId: 'MOTHER' });
      expect(applied.record.beds.H5C1.clinicalCrib).toBeUndefined();
    });

    it('does not reattach the same newborn episode after its administrative discharge', () => {
      const mother = encounter();
      const child = newborn();
      const current = recordWith(mother, child);
      const { applied } = apply(current, [dischargeRow(child)], [mother, child]);

      expect(applied.record.discharges).toEqual([
        expect.objectContaining({ rut: child.run, clinicalEpisodeId: 'NEWBORN' }),
      ]);

      const staleSnapshot = reconcileCensus(applied.record, snapshotOf([mother, child]), {
        reference: REFERENCE,
      });
      const reapplied = applyCensusImportDiff(applied.record, staleSnapshot, {
        idFactory: () => 'second-movement-id',
        now: REFERENCE,
        syncRunId: 'crib-stale-snapshot',
      });

      expect(staleSnapshot.conflicts).toHaveLength(0);
      expect(staleSnapshot.activeClinicalCribs ?? []).toHaveLength(0);
      expect(staleSnapshot.updates).toHaveLength(0);
      expect(reapplied.record.beds.H5C1.clinicalCrib).toBeUndefined();
    });

    it('allows a later newborn episode without RUN after an earlier episode was discharged', () => {
      const mother = encounter();
      const priorChild = newborn();
      const current = recordWith(mother, priorChild);
      const { applied } = apply(current, [dischargeRow(priorChild)], [mother, priorChild]);
      const readmittedChild = { ...priorChild, encounterId: 'NEWBORN-READMISSION' };

      const diff = reconcileCensus(applied.record, snapshotOf([mother, readmittedChild]), {
        reference: REFERENCE,
      });
      const reapplied = applyCensusImportDiff(applied.record, diff, {
        idFactory: () => 'readmission-movement-id',
        now: REFERENCE,
        syncRunId: 'crib-readmission',
      });

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.activeClinicalCribs).toEqual([
        expect.objectContaining({
          parentBedId: 'H5C1',
          patient: expect.objectContaining({ clinicalEpisodeId: 'NEWBORN-READMISSION' }),
        }),
      ]);
      expect(reapplied.record.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: 'NEWBORN-READMISSION',
      });
    });

    it('holds maternal discharge for explicit review when a clinically closed newborn still lacks its own administrative discharge', () => {
      const mother = encounter();
      const child = newborn();
      const closedChild = { ...child, hasMedicalDischarge: true };
      const current = recordWith(mother, child);
      const { enriched, resolved, applied } = apply(
        current,
        [dischargeRow(mother)],
        [mother, closedChild]
      );

      expect(enriched.discharges).toHaveLength(0);
      expect(enriched.maternalDischargeReviews).toEqual([
        expect.objectContaining({
          motherBedId: 'H5C1',
          newbornEpisodeId: 'NEWBORN',
          newbornHasMedicalEpicrisis: true,
        }),
      ]);
      expect(resolved.discharges).toEqual([
        expect.objectContaining({
          bedId: 'H5C1',
          promotedClinicalCrib: expect.objectContaining({
            targetBedId: 'H5C1',
            patient: expect.objectContaining({ clinicalEpisodeId: 'NEWBORN', bedMode: 'Cama' }),
          }),
        }),
      ]);
      expect(applied.record.beds.H5C1).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
        bedMode: 'Cama',
      });
    });
  });
});

describe('clinicalCribDischargeRepairs', () => {
  const now = new Date('2026-09-30T18:30:00Z');
  const plan = (record = repairRecord()) =>
    planRayenCensusImport({
      current: record,
      snapshot: { capturedAt: now.toISOString(), facilityId: 1342, encounters: [] },
    }).diff;

  describe('reviewed current-day malformed newborn discharge repair', () => {
    it('offers a repair-only preview without modifying the record or counting a new discharge', () => {
      const record = repairRecord();
      const original = structuredClone(record);
      const diff = plan(record);
      expect(diff.clinicalCribDischargeRepairs).toHaveLength(1);
      expect(record).toEqual(original);
      expect(diff.summary.discharges).toBe(0);
      expect(requiresReview(diff)).toBe(true);
      expect(hasApplicableCensusChanges(diff)).toBe(true);
      expect(canSyncWithoutMovementConfirmation(diff)).toBe(false);
      const result = applyCensusImportDiff(record, diff, {
        now,
        actor: 'Synthetic operator',
        syncRunId: 'repair-sync',
        idFactory: () => {
          throw new Error('repair must not create movements');
        },
      });
      expect(result.skipped).toEqual([]);
      expect(result.applied.discharges).toBe(0);
      expect(result.record.beds).toEqual(record.beds);
      expect(result.record.discharges[0]).toEqual(record.discharges[0]);
      expect(result.record.discharges[1]).toEqual({
        ...record.discharges[1],
        deletedAt: now.toISOString(),
        deletedBy: 'Synthetic operator',
        deletedReason: 'duplicate_clinical_crib_discharge:canonical-rn',
      });
      expect(
        getActiveDischarges(result.record.discharges).filter(row => row.isNested)
      ).toHaveLength(1);
      expect(getStatisticalDischarges(result.record.discharges)).toHaveLength(1);
      expect(plan(result.record).clinicalCribDischargeRepairs).toEqual([]);
      const retry = applyClinicalCribDischargeRepairs(
        result.record,
        diff.clinicalCribDischargeRepairs,
        new Date('2026-10-01T10:00:00Z'),
        'Other operator'
      );
      expect(retry.skipped).toEqual([]);
      expect(retry.discharges).toEqual(result.record.discharges);
      for (const preferLocal of [true, false]) {
        for (const [remote, local] of [
          [record.discharges, result.record.discharges],
          [result.record.discharges, record.discharges],
        ]) {
          expect(
            getActiveDischarges(mergeMovementArrayById(remote, local, preferLocal))
          ).toHaveLength(2);
        }
      }
    });

    it.each(['11:21', '11:20'])(
      'repairs persisted report copies with time %s from the same import',
      time => {
        const record = repairRecord();
        record.discharges[1].time = time;
        record.discharges = record.discharges.map(
          row => JSON.parse(JSON.stringify(DischargeDataSchema.parse(row))) as DischargeData
        );
        const original = structuredClone(record);
        const diff = plan(record);
        expect(diff.clinicalCribDischargeRepairs).toHaveLength(1);
        const result = applyCensusImportDiff(record, diff, {
          now,
          actor: 'Synthetic operator',
          syncRunId: 'repair-sync',
          idFactory: () => {
            throw new Error('repair must not create movements');
          },
        });
        expect(record).toEqual(original);
        expect(result.record.discharges[0]).toEqual(original.discharges[0]);
        expect(result.record.discharges[2]).toEqual(original.discharges[2]);
        expect(result.record.discharges[1].originalData).toEqual(
          original.discharges[1].originalData
        );
        expect(result.record.discharges[1].deletedAt).toBe(now.toISOString());
        expect(getActiveDischarges(result.record.discharges)).toHaveLength(2);
        expect(getStatisticalDischarges(result.record.discharges)).toHaveLength(1);
        const readback = {
          ...result.record,
          discharges: result.record.discharges.map(row =>
            DischargeDataSchema.parse(JSON.parse(JSON.stringify(row)))
          ),
        };
        expect(getActiveDischarges(readback.discharges)).toHaveLength(2);
        expect(plan(readback).clinicalCribDischargeRepairs).toEqual([]);
      }
    );

    it.each(['different-run', 'different-classification', 'empty-run', 'invalid-classification'])(
      'preserves differing times without matching import evidence (%s)',
      variant => {
        const record = repairRecord();
        const duplicate = record.discharges[1];
        duplicate.time = '11:20';
        const provenance = duplicate.movementProvenance!;
        if (provenance.source !== 'gestion_camas')
          throw new Error('fixture requires import provenance');
        if (variant === 'different-run') provenance.syncRunId = 'other-sync';
        if (variant === 'empty-run') provenance.syncRunId = '  ';
        if (variant === 'different-classification')
          provenance.classifiedAt = '2026-09-30T18:01:00Z';
        if (variant === 'invalid-classification') {
          provenance.classifiedAt = 'invalid';
          record.discharges[0].movementProvenance!.classifiedAt = 'invalid';
        }
        expect(planClinicalCribDischargeRepairs(record)).toEqual([]);
      }
    );

    it.each(['2026-02-30T18:00:00Z', '2026-09-30', '0', '2026-09-30T25:00:00Z'])(
      'rejects invalid classification timestamps even if both rows match (%s)',
      classifiedAt => {
        const record = repairRecord();
        record.discharges[1].time = '11:20';
        for (const row of record.discharges) row.movementProvenance!.classifiedAt = classifiedAt;
        expect(planClinicalCribDischargeRepairs(record)).toEqual([]);
      }
    );

    it.each([
      ['devices', ['VVP#1']],
      ['clinicalEvents', [{ id: 'event', name: 'Protected' }]],
      ['isUPC', true],
      ['diagnosisComments', 'Protected'],
      ['unrecognizedField', 'Protected'],
      ['firstName', 'Manual identity'],
    ])('preserves enriched persisted snapshots (%s)', (field, value) => {
      const record = repairRecord();
      record.discharges = record.discharges.map(
        row => JSON.parse(JSON.stringify(DischargeDataSchema.parse(row))) as DischargeData
      );
      record.discharges[1].originalData = {
        ...record.discharges[1].originalData!,
        [field]: value,
      };
      expect(planClinicalCribDischargeRepairs(record)).toEqual([]);
    });

    it('preserves both rows when the complete movement has an invalid time', () => {
      const record = repairRecord();
      record.discharges[0].time = '99:99';
      expect(planClinicalCribDischargeRepairs(record)).toEqual([]);
    });

    it.each([
      ['different episode', { clinicalEpisodeId: 'other-episode' }],
      ['missing episode', { clinicalEpisodeId: undefined }],

      ['invalid time', { time: '99:99' }],
      ['different day', { movementDate: '2026-09-29' }],
      ['different status', { status: 'Fallecido' }],
      ['statistical newborn', { isNested: false }],
      ['different RUN', { rut: '222222222' }],
      ['contradictory diagnosis', { diagnosis: 'Other diagnosis' }],
      ['IEEH data', { ieehData: { diagnosticoPrincipal: 'Protected report' } }],
      ['independent admission', { admissionDate: '2026-09-28' }],
      ['tombstone', { deletedAt: now.toISOString() }],
    ] as Array<[string, Partial<DischargeData>]>)('preserves %s', (_label, change) => {
      const record = repairRecord();
      record.discharges[1] = { ...record.discharges[1], ...change };
      expect(planClinicalCribDischargeRepairs(record)).toEqual([]);
    });

    it('preserves manual, enriched, legacy and ambiguous rows', () => {
      for (const variant of ['manual', 'legacy', 'enriched', 'ambiguous', 'same-id']) {
        const record = repairRecord();
        const duplicate = record.discharges[1];
        if (variant === 'manual')
          duplicate.movementProvenance = {
            source: 'manual',
            lineageId: 'manual',
            classifiedAt: now.toISOString(),
          };
        if (variant === 'legacy') duplicate.movementProvenance = undefined;
        if (variant === 'enriched')
          duplicate.originalData = {
            ...duplicate.originalData!,
            clinicalEpisodeId: 'rn-episode',
            diagnosisComments: 'Protected clinical data',
          };
        if (variant === 'ambiguous')
          record.discharges.push({ ...record.discharges[0], id: 'another-canonical' });
        if (variant === 'same-id') duplicate.id = record.discharges[0].id;
        expect(planClinicalCribDischargeRepairs(record), variant).toEqual([]);
      }
    });

    it.each([0, 1])('requires fresh review after row %i changes concurrently', index => {
      const record = repairRecord();
      const diff = plan(record);
      const fresh = structuredClone(record);
      fresh.discharges[index].patientName = 'Concurrent correction';
      const result = applyClinicalCribDischargeRepairs(
        fresh,
        diff.clinicalCribDischargeRepairs,
        now
      );
      expect(result.skipped).toHaveLength(1);
      expect(result.discharges).toEqual(fresh.discharges);
      expect(areRayenStructuralPlansEquivalent(diff, plan(fresh))).toBe(false);
    });

    it('accepts fresh repository snapshots with the same data in a different key order', () => {
      const record = repairRecord();
      const repairs = planClinicalCribDischargeRepairs(record);
      const fresh = structuredClone(record);
      fresh.discharges = fresh.discharges.map(
        row =>
          ({
            ...Object.fromEntries(Object.entries(row).reverse()),
            originalData: Object.fromEntries(Object.entries(row.originalData!).reverse()),
          }) as DischargeData
      );
      const result = applyClinicalCribDischargeRepairs(fresh, repairs, now, 'Synthetic operator');
      expect(result.skipped).toEqual([]);
      expect(getActiveDischarges(result.discharges)).toHaveLength(2);
    });

    it.each([undefined, '  '])('preserves the copy without an identified operator (%s)', actor => {
      const record = repairRecord();
      const repairs = planClinicalCribDischargeRepairs(record);
      const result = applyClinicalCribDischargeRepairs(record, repairs, now, actor);
      expect(result.discharges).toEqual(record.discharges);
      expect(result.skipped).toEqual([
        { bedId: 'H6C1', reason: expect.stringMatching(/identificar al operador/) },
      ]);
    });

    it('does not silently add or remove a repair during CAS replanning', () => {
      const diff = plan();
      const noRepair = { ...diff, clinicalCribDischargeRepairs: [] };
      expect(areRayenStructuralPlansEquivalent(diff, noRepair)).toBe(false);
      expect(areRayenStructuralPlansEquivalent(noRepair, diff)).toBe(false);
      expect(areRayenStructuralPlansEquivalent(diff, structuredClone(diff))).toBe(true);
      const record = repairRecord();
      expect(applyClinicalCribDischargeRepairs(record, undefined, now).discharges).toEqual(
        record.discharges
      );
    });
  });
});
