import { createDependencies } from './applyClinicalEnrichmentBatch.fixtures';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { ClinicalFillPatchOperation } from '@/features/rayen-import/contracts/clinicalFillContracts';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import type { ApplyContext } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { persistClinicalBatch } from '@/features/rayen-import/domain/clinicalBatchPersistence';
import { isNeonatalPatient } from '@/features/rayen-import/domain/clinicalCribMaternalAssociation';
import { applyClinicalFillBatch } from '@/features/rayen-import/workflow/applyClinicalEnrichmentBatch';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import {
  ageFromBirthDate,
  rayenToPatientData,
} from '@/features/rayen-import/mapping/rayenToPatientData';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('ageHospitalDay', () => {
  const originalTZ = process.env.TZ;
  afterEach(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
    vi.useRealTimers();
  });

  const cases = [
    ...['22:30', '00:30'].flatMap(time => [
      {
        at: `2026-07-31T${time}:00-06:00`,
        births: [
          ['2026-07-31', '0d'],
          ['2026-07-30', '1d'],
          ['2026-07-02', '29d'],
          ['2026-07-01', '30d'],
          ['2026-06-30', '1m 1d'],
          ['2000-07-31', '26'],
          ['2000-07-30', '26'],
          ['2000-08-01', '25'],
        ],
      },
      {
        at: `2026-01-31T${time}:00-05:00`,
        births: [
          ['2026-01-31', '0d'],
          ['2026-01-30', '1d'],
          ['2026-01-02', '29d'],
          ['2026-01-01', '30d'],
          ['2000-01-31', '26'],
          ['2000-01-30', '26'],
          ['2000-02-01', '25'],
        ],
      },
    ]),
    {
      at: '2026-02-28T22:30:00-05:00',
      births: [
        ['2024-02-29', '2a 0m'],
        ['2026-01-31', '1m 0d'],
      ],
    },
    {
      at: '2024-02-29T00:30:00-05:00',
      births: [
        ['2024-02-29', '0d'],
        ['2024-02-28', '1d'],
      ],
    },
    {
      at: '2026-12-31T22:30:00-05:00',
      births: [
        ['2000-01-01', '26'],
        ['2026-12-31', '0d'],
      ],
    },
    {
      at: '2027-01-01T00:30:00-05:00',
      births: [
        ['2000-01-01', '27'],
        ['2026-12-31', '1d'],
      ],
    },
  ];

  describe.each([
    'UTC',
    'America/Santiago',
    'Pacific/Easter',
    'Pacific/Auckland',
    'Pacific/Pago_Pago',
  ])('hospital age on a %s device', zone => {
    it.each(cases)('uses the hospital date at $at', ({ at, births }) => {
      process.env.TZ = zone;
      for (const [birth, expected] of births) {
        expect(ageFromBirthDate(birth, new Date(at)), `${at} / ${birth}`).toBe(expected);
      }
    });
    it('stores the age without prematurely removing the neonatal age signal', () => {
      process.env.TZ = zone;
      const encounter = {
        encounterId: 'synthetic-episode',
        run: '',
        birthDate: '2026-07-01',
        firstGivenName: 'Persona',
        firstFamilyName: 'Sintetica',
      };
      const before = rayenToPatientData(encounter, new Date('2026-07-31T22:30:00-06:00')).patient;
      const after = rayenToPatientData(encounter, new Date('2026-08-01T00:30:00-06:00')).patient;
      expect(before.age).toBe('30d');
      expect(isNeonatalPatient(before)).toBe(true);
      expect(after.age).toBe('1m 0d');
      expect(isNeonatalPatient(after)).toBe(false);
      expect(after.clinicalEpisodeId).toBe(before.clinicalEpisodeId);
    });
    it('uses the hospital day also when reference defaults to now', () => {
      process.env.TZ = zone;
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-31T22:30:00-06:00'));
      expect(ageFromBirthDate('2026-07-31')).toBe('0d');
    });
    it('preserves invalid and future date rejection', () => {
      process.env.TZ = zone;
      const reference = new Date('2026-07-31T12:00:00-06:00');
      expect(ageFromBirthDate('2026-02-31', reference)).toBe('');
      expect(ageFromBirthDate('2026-08-01', reference)).toBe('');
      expect(ageFromBirthDate(undefined, reference)).toBe('');
      expect(ageFromBirthDate('2026-07-31', new Date(NaN))).toBe('');
    });
  });
});

describe('applyCensusImportDiff.upc', () => {
  const REFERENCE = new Date('2026-07-08T12:00:00-06:00');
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

  const seedBed = (encounter: RayenEncounter, bedIdOverride?: string): [string, PatientData] => {
    const { patient, bedId } = rayenToPatientData(encounter, REFERENCE);
    return [bedIdOverride ?? bedId ?? '', patient];
  };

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

  describe('Rayen UPC review invalidation', () => {
    it('invalidates the UPC review through Rayen moves, including a same-day return', () => {
      const [, patient] = seedBed(makeEncounter());
      const checklist = {
        uciCriteria: [],
        utiCriteria: ['uti_mon_cardiaca'],
        classification: 'UPC_UTI' as const,
        evaluatedAt: '2026-07-08T12:00:00Z',
        evaluatedForDate: '2026-07-08',
        evaluatedBedId: 'R1',
        evaluatedBy: { uid: 'test', displayName: 'Cuenta de prueba' },
        responsibleNurse: {
          name: 'Enfermera de prueba',
          source: 'assigned' as const,
        },
      };
      const original = makeRecord({
        R1: { ...patient, bedId: 'R1', isUPC: true, upcChecklist: checklist },
      });
      const move = (fromBedId: string, toBedId: string) =>
        makeDiff({
          moves: [
            {
              fromBedId,
              toBedId,
              rut: patient.rut,
              patientName: patient.patientName,
              source: makeEncounter(),
            },
          ],
        });
      const moved = applyCensusImportDiff(original, move('R1', 'R2'), makeCtx());
      expect(moved.record.beds.R2.upcChecklist).toEqual({ ...checklist, reviewRequired: true });
      const returned = applyCensusImportDiff(moved.record, move('R2', 'R1'), makeCtx());
      expect(returned.record.beds.R1.upcChecklist).toEqual({ ...checklist, reviewRequired: true });
      expect(original.beds.R1.upcChecklist).toEqual(checklist);
      const unchanged = applyCensusImportDiff(original, makeDiff(), makeCtx());
      expect(unchanged.record.beds.R1.upcChecklist).toEqual(checklist);
    });
  });
});

describe('applyCensusImportDiff.urgencyBeds', () => {
  const REFERENCE = new Date('2026-07-08T12:00:00-06:00');
  const NOW = new Date(2026, 6, 8, 15, 30, 0);

  const makeCtx = (): ApplyContext => ({
    idFactory: () => 'movement-id',
    now: NOW,
    actor: 'Enfermera Rayen',
    syncRunId: 'sync-run-urgency-box',
  });

  const makeRecord = (beds: Record<string, PatientData> = {}): DailyRecord => ({
    date: '2026-07-08',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const makeDiff = (overrides: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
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
    ...overrides,
  });

  const boxSnapshot = (): RayenCensusSnapshot => ({
    capturedAt: '2026-07-08T20:00:00-06:00',
    facilityId: 1342,
    encounters: [
      {
        encounterId: 'BOX-EPISODE',
        run: '100001314',
        firstGivenName: 'Paciente',
        firstFamilyName: 'Prueba',
        birthDate: '1980-01-01',
        service: 'Área Médico Quirúrgica Indiferenciada',
        room: 'B3UEA',
        bed: 'B3UEA',
        admissionDatetime: '2026-07-08T10:00:00-06:00',
        diagnosis: 'Diagnóstico de prueba',
      } satisfies RayenEncounter,
    ],
  });

  describe('applyCensusImportDiff Urgencias occupancy-only beds', () => {
    it('shows an Urgencias box only while its synchronized encounter occupies it', () => {
      const current = makeRecord();
      const { diff } = planRayenCensusImport({
        current,
        snapshot: boxSnapshot(),
        reference: REFERENCE,
      });
      const admitted = applyCensusImportDiff(current, diff, makeCtx());

      expect(admitted.record.beds.BOX3?.patientName).toBe('Paciente Prueba');
      expect(admitted.record.activeExtraBeds).toEqual(['BOX3']);

      const discharged = applyCensusImportDiff(
        admitted.record,
        makeDiff({
          discharges: [
            {
              bedId: 'BOX3',
              rut: admitted.record.beds.BOX3.rut,
              patientName: admitted.record.beds.BOX3.patientName,
              encounterId: 'BOX-EPISODE',
              kind: 'alta',
              status: 'Vivo',
              reason: 'administrative-discharge',
            },
          ],
        }),
        makeCtx()
      );

      expect(discharged.record.beds.BOX3).toEqual(createEmptyPatient('BOX3'));
      expect(discharged.record.activeExtraBeds).not.toContain('BOX3');
    });

    it('does not expose an empty Urgencias box and preserves manually enabled extra beds', () => {
      const current = { ...makeRecord(), activeExtraBeds: ['E1', 'BOX2'] };
      const result = applyCensusImportDiff(current, makeDiff(), makeCtx());

      expect(result.record.activeExtraBeds).toEqual(['E1']);
    });
  });
});

describe('applyClinicalFillBatch.recovery', () => {
  const record = (bedId = 'R1', heartRate = 70, revision = 1): DailyRecord =>
    asStoredDailyRecordShape({
      date: '2026-07-28',
      lastUpdated: `2026-07-28T10:00:0${revision}.000Z`,
      meta: { revision },
      beds: {
        [bedId]: {
          bedId,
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
      target: { censusDate: '2026-07-28', bedId: 'R1', clinicalEpisodeId: 'episode-1' },
      patch: { 'beds.R1.vitalSigns': { heartRate: 82 } },
      clinicalFieldCount: 1,
    },
  ];

  // Exercise the actual rebase, retry, payload and outcome mapping; only the I/O is substituted.
  const setup = (current: DailyRecord) => {
    const deps = createDependencies();
    deps.refreshRecord.mockResolvedValue(current);
    const persistBatch = (batch: ClinicalFillPatchOperation[]) =>
      applyClinicalFillBatch({
        record: record(),
        runId: 'run-recovery',
        refreshRecord: deps.refreshRecord,
        operations: batch,
        invoke: deps.invoke,
        createMutationId: deps.createMutationId,
      });
    const persist = () =>
      persistClinicalBatch({
        operations,
        persist: persistBatch,
        applyWithMetrics: operation => operation(),
        recordRetries: vi.fn(),
        recordPersistenceEvidence: vi.fn(),
        wait: async () => undefined,
      });
    return { ...deps, persist };
  };

  describe('clinical persistence recovery composition', () => {
    it.each(['changed field', 'removed episode'] as const)(
      'leaves clinical data pending without sending a known stale batch: %s',
      async scenario => {
        const current = record('R1', 75, 2);
        if (scenario === 'removed episode') current.beds = {};
        const deps = setup(current);
        const before = structuredClone(current);

        const result = await deps.persist();

        expect(result.patched).toBe(0);
        expect(result.errors).toEqual([expect.objectContaining({ bedId: 'R1', source: 'patch' })]);
        expect(deps.invoke).not.toHaveBeenCalled();
        expect(deps.applyPatch).not.toHaveBeenCalled();
        expect(deps.refreshRecord).toHaveBeenCalledOnce();
        expect(current).toEqual(before);
      }
    );

    it('follows the unchanged episode to its new bed without sending manual specialty', async () => {
      const current = record('R2', 70, 2);
      const deps = setup(current);
      const before = structuredClone(current);

      expect(await deps.persist()).toMatchObject({ patched: 1, errors: [] });
      expect(deps.invoke).toHaveBeenCalledOnce();
      expect(deps.invoke.mock.calls[0]?.[0]).toMatchObject({
        baseRevision: 2,
        patches: [
          {
            bedId: 'R2',
            clinicalEpisodeId: 'episode-1',
            fields: { vitalSigns: { heartRate: 82 } },
          },
        ],
      });
      expect(deps.invoke.mock.calls[0]?.[0].patches[0]?.fields).not.toHaveProperty('specialty');
      expect(current).toEqual(before);
      expect(deps.applyPatch).not.toHaveBeenCalled();
    });

    it('skips the callable when another writer already committed the desired value', async () => {
      const deps = setup(record('R1', 82, 2));
      expect(await deps.persist()).toMatchObject({ errors: [] });
      expect(deps.invoke).not.toHaveBeenCalled();
      expect(deps.applyPatch).not.toHaveBeenCalled();
    });

    it('leaves the batch pending when fresh authority stays unavailable without sending the old base', async () => {
      const current = record('R2', 70, 2);
      const deps = setup(current);
      const before = structuredClone(current);
      deps.refreshRecord.mockRejectedValue(new Error('offline'));

      expect(await deps.persist()).toMatchObject({
        patched: 0,
        errors: [expect.objectContaining({ bedId: 'R1', source: 'patch' })],
      });
      // One calm second read; the old base is never sent.
      expect(deps.refreshRecord).toHaveBeenCalledTimes(2);
      expect(deps.invoke).not.toHaveBeenCalled();
      expect(deps.createMutationId).not.toHaveBeenCalled();
      expect(deps.applyPatch).not.toHaveBeenCalled();
      expect(current).toEqual(before);
    });

    it('recovers a subsequent version conflict using fresh authority and the original mutation identity', async () => {
      const deps = setup(record('R2', 70, 2));
      deps.refreshRecord.mockResolvedValueOnce(record());
      deps.invoke.mockRejectedValueOnce({
        code: 'functions/aborted',
        message: 'revision_mismatch',
      });

      expect(await deps.persist()).toMatchObject({ patched: 1, errors: [] });
      expect(deps.invoke).toHaveBeenCalledTimes(2);
      expect(deps.invoke.mock.calls[0]?.[0]).toMatchObject({
        baseRevision: 1,
        patches: [expect.objectContaining({ bedId: 'R1' })],
      });
      expect(deps.invoke.mock.calls[1]?.[0]).toMatchObject({
        baseRevision: 2,
        mutationId: deps.invoke.mock.calls[0]?.[0].mutationId,
        patches: [expect.objectContaining({ bedId: 'R2' })],
      });
      expect(deps.refreshRecord).toHaveBeenCalledTimes(3);
      expect(deps.createMutationId).toHaveBeenCalledOnce();
      expect(deps.applyPatch).not.toHaveBeenCalled();
    });

    it('retries a lost response with the identical payload and mutation identity', async () => {
      const deps = setup(record());
      deps.invoke.mockRejectedValueOnce({
        code: 'functions/unavailable',
        message: 'response lost',
      });

      expect(await deps.persist()).toMatchObject({ patched: 1, errors: [] });
      expect(deps.invoke).toHaveBeenCalledTimes(2);
      expect(deps.invoke.mock.calls[1]?.[0]).toEqual(deps.invoke.mock.calls[0]?.[0]);
      expect(deps.applyPatch).not.toHaveBeenCalled();
    });

    it('reads the day through the given post-commit read once the batch is committed', async () => {
      const deps = createDependencies();
      deps.refreshRecord.mockResolvedValue(record());
      const refreshCommittedRecord = vi.fn().mockResolvedValue(undefined);

      await applyClinicalFillBatch({
        record: record(),
        runId: 'run-recovery',
        refreshRecord: deps.refreshRecord,
        refreshCommittedRecord,
        operations,
        invoke: deps.invoke,
        createMutationId: deps.createMutationId,
      });

      expect(deps.invoke).toHaveBeenCalledOnce();
      expect(refreshCommittedRecord).toHaveBeenCalledOnce();
      expect(deps.refreshRecord).toHaveBeenCalledOnce();
    });
  });
});
