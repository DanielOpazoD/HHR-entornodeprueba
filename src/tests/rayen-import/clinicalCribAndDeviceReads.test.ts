import '~/eloisa-extension/clinico/clinical-day-runtime.js';
import '~/eloisa-extension/clinico/clinical-history-coverage.js';
import {
  getActiveDischarges,
  getStatisticalDischarges,
} from '@/domain/movements/movementTombstonePolicy';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { ClinicalFillPatchOperation } from '@/features/rayen-import/contracts/clinicalFillContracts';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import {
  applyClinicalCribDischargeRepairs,
  planClinicalCribDischargeRepairs,
} from '@/features/rayen-import/domain/clinicalCribDischargeRepairs';
import { resolveClinicalEnrichmentBatchPolicyForRun } from '@/features/rayen-import/domain/clinicalEnrichmentBatchMode';
import { clinicalCensusDayInRapaNui } from '@/features/rayen-import/domain/historicalCensusSync';
import { mergeClinicalDeviceRead } from '@/features/rayen-import/domain/mergeClinicalDeviceRead';
import { hasApplicableCensusChanges } from '@/features/rayen-import/domain/rayenPreviewClosePolicy';
import { reconcileCensus, requiresReview } from '@/features/rayen-import/domain/reconcileCensus';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { applyClinicalFillBatch } from '@/features/rayen-import/workflow/applyClinicalEnrichmentBatch';
import {
  CLINICAL_BATCH_TRANSPORT_RETRY_DELAY_MS,
  persistClinicalBatch,
} from '@/features/rayen-import/workflow/clinicalBatchPersistence';
import { areRayenStructuralPlansEquivalent } from '@/features/rayen-import/workflow/confirmRayenImport';
import { canSyncWithoutMovementConfirmation } from '@/features/rayen-import/workflow/rayenSnapshotPreview';
import {
  buildRayenSyncCoverage,
  countRayenSyncIssueCauses,
} from '@/features/rayen-import/workflow/rayenSyncHistory';
import { DischargeDataSchema } from '@/schemas/zod/movements';
import { mergeMovementArrayById } from '@/services/repositories/conflictResolutionMovementMergePolicy';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DeviceInstance } from '@/types/domain/devices';
import type { DischargeData } from '@/types/domain/movements';
import { Specialty } from '@/types/domain/patientClassification';
import { CHILEAN_HOLIDAYS } from '@/utils/chileanHolidays';
import { applyPatches } from '@/utils/patchUtils';
import { describe, expect, it, vi } from 'vitest';
import { createDependencies } from './applyClinicalEnrichmentBatch.fixtures';
import {
  apply,
  dischargeRow,
  encounter,
  newborn,
  recordWith,
  REFERENCE,
  resolveAllMaternalHospitalize,
  seed,
  snapshotOf,
} from './clinicalCribDischargePromotion.fixtures';
import { repairRecord } from './clinicalCribDischargeRepairs.fixtures';
import { runClinicalFill, type ClinicalFillDeps } from './support/batchClinicalFill';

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

describe('clinicalCribSnapshotOmission', () => {
  const OMIT_REFERENCE = new Date('2026-07-08T12:00:00-06:00');

  const mother: RayenEncounter = {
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
  };

  const child: RayenEncounter = {
    ...mother,
    encounterId: 'NEWBORN',
    run: '',
    firstGivenName: 'RN de Ana',
    birthDate: '2026-07-08',
    room: 'Cunas',
    bed: 'CH5C1',
    clinicalCribParentBedId: 'H5C1',
  };

  const seedEncounter = (enc: RayenEncounter) => rayenToPatientData(enc, OMIT_REFERENCE).patient;
  const clinicalCribSeed = (enc: RayenEncounter) => ({
    ...seedEncounter(enc),
    specialty: Specialty.PEDIATRIA,
    identityStatus: 'provisional' as const,
  });

  const record: DailyRecord = {
    date: '2026-07-08',
    beds: { H5C1: { ...seedEncounter(mother), clinicalCrib: clinicalCribSeed(child) } },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  };

  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-07-08T20:00:00-06:00',
    facilityId: 1342,
    encounters: [mother],
  };

  const motherDischarge: EgresoReportRow = {
    encounterId: mother.encounterId,
    run: mother.run,
    patientName: 'Ana Perez',
    bedLabel: 'H5C1',
    servicio: mother.service ?? '',
    edad: '40',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '08-07-2026 12:00',
  };

  it('retains a promoted newborn when verified bed enrichment is temporarily unavailable', () => {
    const promoted = { ...clinicalCribSeed(child), bedId: 'H5C1', bedMode: 'Cuna' as const };
    const current: DailyRecord = { ...record, beds: { H5C1: promoted } };
    const unenrichedChild = { ...child, clinicalCribParentBedId: undefined };
    const diff = reconcileCensus(
      current,
      { ...snapshot, encounters: [unenrichedChild] },
      { reference: OMIT_REFERENCE }
    );

    expect(diff.conflicts).toHaveLength(0);
    expect(diff.admissions).toHaveLength(0);
    expect(diff.summary.unchanged).toBe(1);
  });

  it('retains a known crib when verified bed enrichment is temporarily unavailable', () => {
    const unenrichedChild = { ...child, clinicalCribParentBedId: undefined };
    const diff = reconcileCensus(
      record,
      { ...snapshot, encounters: [mother, unenrichedChild] },
      { reference: OMIT_REFERENCE }
    );

    expect(diff.conflicts).toHaveLength(0);
    expect(diff.admissions).toHaveLength(0);
    expect(diff.updates).toHaveLength(0);
    expect(diff.summary.unchanged).toBe(2);
  });

  it('carries an unenriched known crib with its principal patient move', () => {
    const priorMother = { ...mother, room: 'H4' };
    const current: DailyRecord = {
      ...record,
      beds: { H4C1: { ...seedEncounter(priorMother), clinicalCrib: clinicalCribSeed(child) } },
    };
    const unenrichedChild = { ...child, clinicalCribParentBedId: undefined };
    const diff = reconcileCensus(
      current,
      {
        ...snapshot,
        encounters: [mother, unenrichedChild],
      },
      { reference: OMIT_REFERENCE }
    );
    const applied = applyCensusImportDiff(current, diff, {
      idFactory: () => 'unenriched-parent-move',
      now: OMIT_REFERENCE,
      syncRunId: 'unenriched-parent-move',
    });

    expect(diff.conflicts).toHaveLength(0);
    expect(applied.record.beds.H5C1.clinicalCrib).toMatchObject({ clinicalEpisodeId: 'NEWBORN' });
  });

  it('retains and promotes the nested newborn when one snapshot omits it', () => {
    const diff = reconcileCensus(record, snapshot, { reference: OMIT_REFERENCE });
    const enriched = applyEgresoReport(diff, [motherDischarge], record);
    expect(enriched.conflicts).toHaveLength(0);
    expect(enriched.maternalDischargeReviews).toEqual([
      expect.objectContaining({ motherBedId: 'H5C1', newbornEpisodeId: 'NEWBORN' }),
    ]);
    const resolved = resolveAllMaternalHospitalize(record, enriched, OMIT_REFERENCE);
    const applied = applyCensusImportDiff(record, resolved, {
      idFactory: () => 'movement-id',
      now: OMIT_REFERENCE,
      syncRunId: 'crib-snapshot-omission',
    });

    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      bedMode: 'Cama',
    });
  });

  it('promotes an omitted newborn without RUN and preserves its local clinical notes', () => {
    const childWithoutRun = { ...child, run: '' };
    const current: DailyRecord = {
      ...record,
      beds: {
        H5C1: {
          ...seedEncounter(mother),
          clinicalCrib: {
            ...clinicalCribSeed(childWithoutRun),
            handoffNote: 'Vigilancia neonatal',
          },
        },
      },
    };
    const diff = reconcileCensus(current, snapshot, { reference: OMIT_REFERENCE });
    const enriched = applyEgresoReport(diff, [motherDischarge], current);
    const resolved = resolveAllMaternalHospitalize(current, enriched, OMIT_REFERENCE);
    const applied = applyCensusImportDiff(current, resolved, {
      idFactory: () => 'movement-without-run',
      now: OMIT_REFERENCE,
      syncRunId: 'crib-without-run',
    });

    expect(enriched.conflicts).toHaveLength(0);
    expect(resolved.summary.unchanged).toBe(0);
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      bedMode: 'Cama',
      handoffNote: 'Vigilancia neonatal',
    });
  });

  it('matches a visible newborn without RUN by episode and preserves local notes', () => {
    const childWithoutRun = { ...child, run: '' };
    const current: DailyRecord = {
      ...record,
      beds: {
        H5C1: {
          ...seedEncounter(mother),
          clinicalCrib: { ...clinicalCribSeed(childWithoutRun), handoffNote: 'Control térmico' },
        },
      },
    };
    const currentSnapshot = { ...snapshot, encounters: [mother, childWithoutRun] };
    const diff = reconcileCensus(current, currentSnapshot, { reference: OMIT_REFERENCE });
    const enriched = applyEgresoReport(diff, [motherDischarge], current);
    const resolved = resolveAllMaternalHospitalize(current, enriched, OMIT_REFERENCE);
    const applied = applyCensusImportDiff(current, resolved, {
      idFactory: () => 'movement-by-episode',
      now: OMIT_REFERENCE,
      syncRunId: 'crib-without-run-by-episode',
    });

    expect(enriched.conflicts).toHaveLength(0);
    expect(resolved.summary.unchanged).toBe(0);
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      bedMode: 'Cama',
      handoffNote: 'Control térmico',
    });
  });

  it('promotes the omitted nested newborn at the moved mother destination', () => {
    const priorMother = { ...mother, room: 'H4' };
    const current: DailyRecord = {
      ...record,
      beds: { H4C1: { ...seedEncounter(priorMother), clinicalCrib: clinicalCribSeed(child) } },
    };
    const diff = reconcileCensus(current, snapshot, { reference: OMIT_REFERENCE });
    const enriched = applyEgresoReport(diff, [motherDischarge], current);
    const resolved = resolveAllMaternalHospitalize(current, enriched, OMIT_REFERENCE);
    const applied = applyCensusImportDiff(current, resolved, {
      idFactory: () => 'movement-id',
      now: OMIT_REFERENCE,
      syncRunId: 'crib-snapshot-omission-after-move',
    });

    expect(enriched.conflicts).toHaveLength(0);
    expect(enriched.moves).toHaveLength(0);
    expect(enriched.maternalDischargeReviews).toEqual([
      expect.objectContaining({
        motherBedId: 'H4C1',
        suggestedTargetBedId: 'H5C1',
        newbornEpisodeId: 'NEWBORN',
      }),
    ]);
    expect(applied.record.beds.H4C1).toEqual(createEmptyPatient('H4C1'));
    expect(applied.record.beds.H5C1).toMatchObject({
      clinicalEpisodeId: 'NEWBORN',
      bedMode: 'Cama',
    });
  });
});

describe('clinicalDayRuntimeExtension', () => {
  const runtime = (
    globalThis as typeof globalThis & {
      HhrClinicalDayRuntime: {
        calendarDayAt: (date: Date) => string;
        clinicalDayAt: (date: Date) => string | null;
        historyLookbackDays: (censusDate: string, now?: Date) => number;
        holidays: string[];
      };
    }
  ).HhrClinicalDayRuntime;
  const historyCoverage = (
    globalThis as typeof globalThis & {
      HhrClinicalHistoryCoverage: {
        resolveWindow: (
          lookbackDays: number,
          startedAt: Date,
          completedAt: Date
        ) => { startIsoDay: string; endIsoDay: string } | null;
      };
    }
  ).HhrClinicalHistoryCoverage;

  describe('trusted extension clinical-day calendar', () => {
    it('stays in parity with the HHR holiday calendar', () => {
      expect(runtime.holidays).toEqual(CHILEAN_HOLIDAYS);
    });

    it('uses the same business and non-business handoff as HHR', () => {
      const instants = [
        new Date('2026-07-25T14:30:00.000Z'),
        new Date('2026-07-25T15:01:00.000Z'),
        new Date('2026-07-16T14:30:00.000Z'),
        new Date('2026-07-16T15:01:00.000Z'),
      ];
      for (const instant of instants) {
        expect(runtime.clinicalDayAt(instant)).toBe(clinicalCensusDayInRapaNui(instant));
      }
    });

    it('retains the calendar morning while the prior clinical day is still active', () => {
      const saturdayMorning = new Date('2026-07-25T14:30:00.000Z');
      expect(runtime.calendarDayAt(saturdayMorning)).toBe('2026-07-25');
      expect(runtime.clinicalDayAt(saturdayMorning)).toBe('2026-07-24');
    });

    it('fails closed after the governed holiday horizon', () => {
      expect(runtime.clinicalDayAt(new Date('2029-01-01T14:30:00.000Z'))).toBeNull();
    });

    it('reaches the selected historical day while keeping current-day reads short', () => {
      const now = new Date('2026-07-28T18:00:00.000Z');

      expect(runtime.historyLookbackDays('2026-07-28', now)).toBe(2);
      expect(runtime.historyLookbackDays('2026-07-27', now)).toBe(3);
      expect(runtime.historyLookbackDays('2026-07-21', now)).toBe(9);
      expect(runtime.historyLookbackDays('2026-07-14', now)).toBe(16);
      expect(runtime.historyLookbackDays('fecha-invalida', now)).toBe(14);
      expect(runtime.historyLookbackDays('2026-07-29', now)).toBe(14);
    });

    it('certifies only the conservative interior of a read completed on one local day', () => {
      const sameDayStart = new Date('2026-07-28T18:00:00.000Z');
      const sameDayEnd = new Date('2026-07-29T04:00:00.000Z');
      expect(historyCoverage.resolveWindow(14, sameDayStart, sameDayEnd)).toEqual({
        startIsoDay: '2026-07-16',
        endIsoDay: '2026-07-27',
      });
      expect(
        historyCoverage.resolveWindow(14, sameDayStart, new Date('2026-07-29T12:00:00.000Z'))
      ).toBeNull();
      expect(historyCoverage.resolveWindow(2, sameDayStart, sameDayEnd)).toBeNull();
    });
  });
});

describe('clinicalDeviceReadFailures', () => {
  const DAY = '2026-10-18';
  const now = () => new Date('2026-10-18T18:00:00Z');
  const row = { name: 'CVC', installationDatetime: '2026-10-16T12:30:33.14-03:00' };
  const patient = () =>
    mergeClinicalDeviceRead(
      {
        ...createEmptyPatient('R1'),
        patientName: 'PACIENTE SINTETICO FALLOS',
        rut: '99999993-3',
        clinicalEpisodeId: 'synthetic-failure-episode',
        admissionDate: '2026-10-15',
      },
      { source: 'json', entries: [row], textItems: [] },
      DAY,
      { now, createId: () => 'synthetic-cvc' }
    );
  const census = () => ({ ...buildInitializedDayRecord(DAY, null), beds: { R1: patient() } });
  const dependencies = (): ClinicalFillDeps => ({
    fetchDeviceReport: vi.fn().mockResolvedValue({ source: 'json', entries: [], base64: '' }),
    extractDeviceItems: vi.fn().mockResolvedValue([]),
    fetchHistoryScales: vi.fn().mockResolvedValue({ events: [], nursingActivity: [] }),
    fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
    fetchCudyrCategories: vi
      .fn()
      .mockResolvedValue({ items: [], source: 'gestion_camas', historyAvailable: true }),
    applyPatch: vi.fn().mockResolvedValue(undefined),
    now,
    createId: () => 'synthetic-cvc',
  });

  describe('device source failures through the clinical runner', () => {
    it.each([
      { label: 'failed read', report: { error: 'synthetic network failure', base64: '' } },
      {
        label: 'session error with a misleading empty list',
        report: {
          error: 'Sesión requerida',
          errorCode: 'session_required',
          source: 'json',
          entries: [],
          base64: '',
        },
      },
      { label: 'JSON without an array', report: { source: 'json', base64: '' } },
      {
        label: 'JSON with a malformed row',
        report: { source: 'json', entries: [null], base64: '' },
      },
    ])('keeps devices on $label', async ({ report }) => {
      const record = census();
      const deps = dependencies();
      deps.fetchDeviceReport = vi.fn().mockResolvedValue(report);
      const result = await runClinicalFill(record, DAY, deps);
      expect(result.errors.some(error => error.source === 'devices')).toBe(true);
      const applyMock = vi.mocked(deps.applyPatch);
      expect(
        applyMock.mock.calls.every(
          ([patch]) => !Object.keys(patch).some(key => /device/i.test(key))
        )
      ).toBe(true);
      expect(record.beds.R1.devices).toEqual(['CVC']);
    });

    it('does not retry an expired session or persist a text guess instead of the source code', async () => {
      const deps = dependencies();
      const failure = { error: 'Revisa la conexión.', errorCode: 'session_required' };
      deps.fetchPatientClinicalBundle = vi.fn().mockResolvedValue({
        devices: { base64: '', ...failure },
        history: { events: [], ...failure },
        forms: { forms: [], ...failure },
      });
      const result = await runClinicalFill(census(), DAY, deps);
      expect(
        [deps.fetchDeviceReport, deps.fetchHistoryScales, deps.fetchScalesForms].map(
          read => vi.mocked(read).mock.calls.length
        )
      ).toEqual([0, 0, 0]);
      expect(result.errors.map(issue => issue.source)).toEqual(
        expect.arrayContaining(['devices', 'staffing', 'scales', 'vitals'])
      );
      expect(countRayenSyncIssueCauses(result.errors)).toEqual({
        'devices:session_required': 1,
        'scales:session_required': 2,
        'vitals:session_required': 2,
        'staffing:session_required': 1,
      });
    });

    it('recovers a temporary read once, retaining a typed timeout on failure', async () => {
      const deps = dependencies();
      deps.fetchHistoryScales = vi.fn().mockResolvedValue({
        events: [],
        error: 'Servicio sin respuesta',
        errorCode: 'source_timeout',
      });
      const result = await runClinicalFill(census(), DAY, deps);
      expect(deps.fetchHistoryScales).toHaveBeenCalledTimes(2);
      expect(result.performance?.counters).toMatchObject({ retries: 1, timeouts: 1 });
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          source: 'staffing',
          reason: 'source_timeout',
          cause: 'source_timeout',
        })
      );
    });

    it('never promotes code-only failures to verified empty history or forms', async () => {
      const deps = dependencies();
      deps.fetchPatientClinicalBundle = vi.fn().mockResolvedValue({
        devices: { base64: '', entries: [], source: 'json' },
        history: { events: [], errorCode: 'permission_denied' },
        forms: { forms: [], errorCode: 'invalid_request' },
      });
      const result = await runClinicalFill(census(), DAY, deps);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: 'staffing', cause: 'permission_denied' }),
          expect.objectContaining({ source: 'vitals', cause: 'invalid_request' }),
        ])
      );
    });

    it('persists a successful retirement and emits no second clinical patch on resynchronization', async () => {
      const record = census();
      const deps = dependencies();
      const first = await runClinicalFill(record, DAY, deps);
      expect(first.errors).toEqual([]);
      expect(vi.mocked(deps.applyPatch).mock.calls).toHaveLength(1);
      const patch = vi.mocked(deps.applyPatch).mock.calls[0][0];
      const persisted = applyPatches(record, patch);
      expect(persisted.beds.R1.devices).toEqual([]);
      expect(persisted.beds.R1.deviceInstanceHistory?.[0]).toMatchObject({
        status: 'Removed',
        removalDate: DAY,
        removalSource: 'eloisa-absence',
      } satisfies Partial<DeviceInstance>);
      vi.mocked(deps.applyPatch).mockClear();
      const second = await runClinicalFill(persisted, DAY, deps);
      expect(second.errors).toEqual([]);
      expect(deps.applyPatch).not.toHaveBeenCalled();
    });
  });
});

describe('clinicalEnrichmentBatchMode', () => {
  const record = (
    clinicalBatchMode?: 'off' | 'shadow' | 'enforced'
  ): Pick<DailyRecord, 'date' | 'rayenSync' | 'rayenSyncHistory'> => ({
    date: '2026-08-04',
    rayenSync: {
      runId: 'latest-run',
      at: '2026-08-04T10:00:00.000Z',
      by: 'Operador HHR',
    },
    rayenSyncHistory: [
      {
        id: 'latest-run',
        sourceDate: '2026-08-04',
        startedAt: '2026-08-04T10:00:00.000Z',
        by: 'Operador HHR',
        status: 'applied',
        policy: { mode: 'preview', revision: 8, clinicalBatchMode },
      },
      {
        id: 'older-run',
        sourceDate: '2026-08-04',
        startedAt: '2026-08-04T09:00:00.000Z',
        by: 'Operador HHR',
        status: 'complete',
        policy: { mode: 'preview', revision: 7, clinicalBatchMode: 'shadow' },
      },
    ],
  });

  it('uses the server policy frozen for the requested run', () => {
    expect(resolveClinicalEnrichmentBatchPolicyForRun(record('enforced'), 'older-run')).toBe(
      'unavailable'
    );
    expect(resolveClinicalEnrichmentBatchPolicyForRun(record('enforced'), 'latest-run')).toEqual({
      runId: 'latest-run',
      revision: 8,
      sourceDate: '2026-08-04',
    });
  });

  it.each(['complete', 'partial', 'failed'] as const)(
    'does not authorize new clinical work from a %s run',
    status => {
      const terminal = record('shadow');
      terminal.rayenSyncHistory![0].status = status;

      expect(resolveClinicalEnrichmentBatchPolicyForRun(terminal, 'latest-run')).toBe(
        'unavailable'
      );
    }
  );

  it('rejects legacy events and missing run evidence', () => {
    expect(resolveClinicalEnrichmentBatchPolicyForRun(record(undefined), 'latest-run')).toBe(
      'unavailable'
    );
    expect(resolveClinicalEnrichmentBatchPolicyForRun(record('enforced'), 'unknown-run')).toBe(
      'unavailable'
    );
    expect(resolveClinicalEnrichmentBatchPolicyForRun({ date: '2026-08-04' })).toBe('unavailable');
  });

  it.each(['off', 'shadow', undefined] as const)(
    'leaves retired or missing policy %s unavailable',
    mode => {
      expect(resolveClinicalEnrichmentBatchPolicyForRun(record(mode))).toBe('unavailable');
    }
  );

  it('rejects uninitialized enforced policy', () => {
    const invalid = record('enforced');
    invalid.rayenSyncHistory![0].policy!.revision = 0;
    expect(resolveClinicalEnrichmentBatchPolicyForRun(invalid)).toBe('unavailable');
  });

  it('rejects malformed structural policy evidence at runtime', () => {
    const malformed = record('shadow');
    Object.assign(malformed.rayenSyncHistory![0].policy!, { mode: 'unsafe-auto' });

    expect(resolveClinicalEnrichmentBatchPolicyForRun(malformed)).toBe('unavailable');
  });
});
