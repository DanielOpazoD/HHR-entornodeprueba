import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import {
  applyCensusImportDiff,
  buildDischarge,
} from '@/features/rayen-import/domain/applyCensusImportDiff';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

const MOTHER_RUN = '10.000.116-0';

const makePatient = (
  overrides: Partial<DailyRecord['beds'][string]>
): DailyRecord['beds'][string] =>
  ({ ...EMPTY_PATIENT, ...overrides }) as DailyRecord['beds'][string];

const makeMotherWithCrib = (): DailyRecord['beds'][string] =>
  makePatient({
    bedId: 'H5C1',
    patientName: 'Torol Corivama Vovipevi Linava',
    rut: MOTHER_RUN,
    clinicalEpisodeId: '1001',
    admissionDate: '2026-08-31',
    admissionTime: '10:00',
    biologicalSex: 'Femenino',
    clinicalCrib: makePatient({
      bedId: 'H5C1',
      bedMode: 'Cuna',
      patientName: 'Rn De Torol Vovipevi Linava',
      rut: MOTHER_RUN,
      clinicalEpisodeId: '1002',
      admissionDate: '2026-08-31',
    }),
  });

const makeRecord = (
  beds: DailyRecord['beds'],
  extra: Partial<DailyRecord> = {},
  date = '2026-09-02'
): DailyRecord =>
  ({
    date,
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: `${date}T10:00:00.000Z`,
    ...extra,
  }) as DailyRecord;

const makeMotherEncounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
  encounterId: '1001',
  run: MOTHER_RUN,
  firstGivenName: 'Torol Corivama',
  firstFamilyName: 'Vovipevi',
  secondFamilyName: 'Linava',
  birthDate: '2000-01-01',
  administrativeSex: 'Mujer',
  service: 'Área Médico Quirúrgica Indiferenciada',
  room: 'H5',
  bed: 'C1',
  admissionDatetime: '2026-08-31T12:00:00-04:00',
  diagnosis: 'Parto',
  ...overrides,
});

const makeCribEncounter = (encounterId = '1002', firstGivenName = 'Rn De Torol'): RayenEncounter =>
  makeMotherEncounter({
    encounterId,
    firstGivenName,
    birthDate: '2026-08-31',
    room: 'Cunas',
    bed: 'CH5C1',
    clinicalCribParentBedId: 'H5C1',
    admissionDatetime: '2026-08-31T13:00:00-04:00',
  });

const closedEncounter = (source: RayenEncounter): RayenEncounter => ({
  ...source,
  hasMedicalDischarge: true,
  hasNurseDischarge: true,
});

const snapshotOf = (
  encounters: RayenEncounter[],
  capturedAt = '2026-09-02T12:00:00-06:00'
): RayenCensusSnapshot => ({
  capturedAt,
  facilityId: 1342,
  encounters,
  isComplete: true,
});

const createApplyCtx = () => ({
  idFactory: (() => {
    let n = 0;
    return () => `id-${++n}`;
  })(),
  now: new Date('2026-09-02T15:00:00'),
  syncRunId: 'test',
});

const runReplanPipeline = async (
  record: DailyRecord,
  snapshot: RayenCensusSnapshot,
  rows: EgresoReportRow[],
  lookupConfirms: string[] = []
) => {
  const repository = {
    getForDate: vi.fn().mockResolvedValue(null),
    getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
  } as unknown as DailyRecordRepositoryPort;
  const lookupEgresos = vi
    .fn()
    .mockImplementation(async (targets: Array<{ run: string; encounterId: string }>) =>
      targets.map(target => ({
        run: target.run,
        encounterId: target.encounterId,
        egreso: lookupConfirms.includes(target.encounterId)
          ? {
              hasAdministrativeDischarge: true,
              hasMedicalDischarge: true,
              hasNurseDischarge: true,
              dateDischarge: '2026-09-02T10:00:00',
              dischargeDestinationName: 'Domicilio',
            }
          : undefined,
      }))
    );
  return replanRayenStructure(
    record,
    {
      sourceSnapshot: snapshot,
      egresoRows: rows,
      reportDate: '2026-09-02',
      isHistoricalDay: false,
      invalidEpisodeIds: new Set<string>(),
    },
    {
      dailyRecord: repository,
      isAdmin: false,
      fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
      fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
      lookupEgresos,
    }
  );
};

describe('replanRayenStructure', () => {
  const encounter: RayenEncounter = {
    encounterId: 'episode-1',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1980-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H1',
    bed: 'C2',
    admissionDatetime: '2026-07-28T10:00:00-06:00',
    diagnosis: 'Neumonía',
  };

  const snapshot = snapshotOf([encounter], '2026-07-28T20:00:00-06:00');
  const makeJulyRecord = (beds: DailyRecord['beds']): DailyRecord =>
    makeRecord(beds, {}, '2026-07-28');

  const repository = {
    getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
    getForDate: vi.fn().mockResolvedValue(null),
  } as unknown as DailyRecordRepositoryPort;

  const dependencies = {
    dailyRecord: repository,
    isAdmin: false,
    fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
    fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
    lookupEgresos: vi.fn().mockResolvedValue([]),
  };

  it.each([false, true])(
    'does not confirm a blank historical census from unavailable population evidence (later live patient: %s)',
    async laterPatient => {
      const record = { ...makeJulyRecord({}), date: '2026-07-01' };
      await expect(
        replanRayenStructure(
          record,
          {
            sourceSnapshot: { ...snapshot, encounters: laterPatient ? [encounter] : [] },
            egresoRows: [],
            reportDate: record.date,
            isHistoricalDay: true,
            invalidEpisodeIds: new Set<string>(),
          },
          dependencies
        )
      ).rejects.toThrow('No hay evidencia suficiente');
    }
  );

  it('preserves an existing historical day with recorded movements even if its occupancy is now empty', async () => {
    const record = {
      ...makeJulyRecord({}),
      date: '2026-07-01',
      discharges: [{ patientName: 'Paciente conservado' }],
    } as DailyRecord;
    const diff = await replanRayenStructure(
      record,
      {
        sourceSnapshot: { ...snapshot, encounters: [] },
        egresoRows: [],
        reportDate: record.date,
        isHistoricalDay: true,
        invalidEpisodeIds: new Set<string>(),
      },
      dependencies
    );
    expect(diff.admissions).toEqual([]);
    expect(record.discharges).toHaveLength(1);
  });

  it.each(['recorded', 'deleted', 'other-episode'] as const)(
    'keeps death only for the exact active historical episode (%s)',
    async outcome => {
      const deleted = outcome === 'deleted';
      const patient = { ...rayenToPatientData(encounter).patient, admissionDate: '2026-07-26' };
      const current = makeJulyRecord({ H1C2: patient });
      const previous = { ...makeJulyRecord({}), date: '2026-07-27' };
      previous.discharges = [
        {
          ...buildDischarge(
            patient,
            {
              bedId: 'H1C2',
              rut: patient.rut,
              patientName: patient.patientName,
              encounterId: patient.clinicalEpisodeId,
              kind: 'alta',
              status: 'Fallecido',
              reason: 'administrative-discharge',
              correctedDay: previous.date,
              correctedTime: '18:00',
            },
            previous,
            {
              idFactory: () => 'synthetic-death',
              now: new Date('2026-07-27T23:00:00Z'),
              syncRunId: 'synthetic-run',
            }
          ),
          ...(deleted ? { deletedAt: '2026-07-28T01:00:00Z' } : {}),
          ...(outcome === 'other-episode' ? { clinicalEpisodeId: 'previous-episode' } : {}),
        },
      ];
      const result = await replanRayenStructure(
        current,
        {
          sourceSnapshot: { ...snapshot, encounters: [] },
          reportDate: current.date,
          isHistoricalDay: false,
          invalidEpisodeIds: new Set<string>(),
          egresoRows: [
            {
              run: patient.rut,
              patientName: patient.patientName,
              encounterId: patient.clinicalEpisodeId,
              bedLabel: 'H1C2',
              destino: 'Domicilio',
              fechaEgreso: '27-07-2026 18:00',
              servicio: '',
              edad: '',
              motivo: '',
              exactEpisodeVerification: 'verified',
            },
          ],
        },
        {
          ...dependencies,
          dailyRecord: {
            ...repository,
            getAuthoritativeForDate: vi.fn().mockResolvedValue(previous),
            getLocalForDateWithMeta: vi.fn().mockResolvedValue({
              record: previous,
              hasPendingWrites: false,
              writeState: 'none',
            }),
          },
        }
      );
      expect(result.discharges).toMatchObject([
        {
          status: outcome === 'recorded' ? 'Fallecido' : 'Vivo',
          historicalMovementRecorded: outcome === 'recorded',
        },
      ]);
      expect(result.previousDayEdits ?? []).toHaveLength(outcome === 'recorded' ? 0 : 1);
    }
  );

  it('shares the D-1 read for a night admission and renews it on a new revision', async () => {
    const overnight = {
      ...encounter,
      encounterId: '12345',
      admissionDatetime: '2026-07-28T02:15:00-06:00',
    };
    const getAuthoritativeForDate = vi.fn().mockResolvedValue(null);
    const fetchPatientFlowReport = vi.fn().mockResolvedValue({ base64: '' });
    const dailyRecord = {
      ...repository,
      getAuthoritativeForDate,
      getLocalForDateWithMeta: vi.fn().mockResolvedValue({ record: null }),
    };
    const evidence = {
      sourceSnapshot: { ...snapshot, encounters: [overnight] },
      egresoRows: [],
      reportDate: '2026-07-28',
      isHistoricalDay: false,
      invalidEpisodeIds: new Set<string>(),
    };
    for (let i = 0; i < 2; i++) {
      await replanRayenStructure(makeJulyRecord({}), evidence, {
        ...dependencies,
        dailyRecord,
        fetchPatientFlowReport,
      });
    }
    expect(fetchPatientFlowReport).toHaveBeenCalledWith(overnight.encounterId);
    expect(getAuthoritativeForDate.mock.calls).toEqual([['2026-07-27'], ['2026-07-27']]);
  });

  it('corrects the name and RUN of a unique episode, isolating an ambiguous RUN', async () => {
    const mapped = rayenToPatientData(
      { ...encounter, run: '12345678-5', firstGivenName: 'Anterior', birthDate: '1981-01-01' },
      new Date(snapshot.capturedAt)
    );
    const bedId = mapped.bedId!;
    const current = makeJulyRecord({
      [bedId]: { ...mapped.patient, documentManualOverride: true },
    });
    const evidence = {
      sourceSnapshot: snapshot,
      egresoRows: [],
      reportDate: current.date,
      isHistoricalDay: false,
      invalidEpisodeIds: new Set<string>(),
    };
    const plan = () => replanRayenStructure(current, evidence, dependencies);
    const diff = await plan();
    expect(diff.conflicts).toHaveLength(0);
    const synced = applyCensusImportDiff(current, diff, {
      now: new Date(snapshot.capturedAt),
      idFactory: () => 'test',
      syncRunId: 'test',
    });
    expect(synced.record.beds[bedId]).toMatchObject({
      clinicalEpisodeId: encounter.encounterId,
      patientName: expect.stringMatching(/Ana/i),
      birthDate: encounter.birthDate,
      rut: rayenToPatientData(encounter, new Date(snapshot.capturedAt)).patient.rut,
    });
    expect(synced.record.beds[bedId]?.documentManualOverride).toBeUndefined();
    const moving = makeJulyRecord({ R1: { ...mapped.patient, bedId: 'R1' } });
    const movePlan = await replanRayenStructure(moving, evidence, dependencies);
    expect(movePlan.moves).toHaveLength(1);
    const moved = applyCensusImportDiff(moving, movePlan, {
      idFactory: () => 'test',
      syncRunId: 'test',
      now: new Date(snapshot.capturedAt),
    });
    expect(moved.record.beds[bedId]?.rut).toBe(synced.record.beds[bedId]?.rut);
    expect(moved.record.beds[bedId]?.patientName).toBe(synced.record.beds[bedId]?.patientName);
    current.beds.R2 = {
      ...createEmptyPatient('R2'),
      patientName: 'Otra persona',
      clinicalEpisodeId: 'other',
      rut: encounter.run,
    };
    expect((await plan()).updates).toHaveLength(0);
    expect((await plan()).conflicts[0]?.diagnostic?.source).toBe('identity');
  });

  it('rebuilds the plan against the fresh HHR revision using the same Rayen capture', async () => {
    const evidence = {
      sourceSnapshot: snapshot,
      egresoRows: [],
      reportDate: '2026-07-28',
      isHistoricalDay: false,
      invalidEpisodeIds: new Set<string>(),
    } as const;

    const captureDay = new Date('2026-07-28T12:00:00-06:00');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(captureDay);
    try {
      const initial = await replanRayenStructure(makeJulyRecord({}), evidence, dependencies);
      expect(initial.admissions).toHaveLength(1);

      const mapped = rayenToPatientData(encounter, captureDay);
      const fresh = await replanRayenStructure(
        makeJulyRecord({ [mapped.bedId ?? 'H1C2']: mapped.patient }),
        evidence,
        dependencies
      );

      expect(fresh.admissions).toHaveLength(0);
      expect(fresh.updates).toHaveLength(0);
      expect(fresh.unchangedCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-evaluates conflicts instead of carrying conflicts from an obsolete HHR revision', async () => {
    const occupied = rayenToPatientData(encounter, new Date('2026-07-28T12:00:00-06:00'));
    const evidence = {
      sourceSnapshot: snapshot,
      egresoRows: [],
      reportDate: '2026-07-28',
      isHistoricalDay: false,
      invalidEpisodeIds: new Set<string>(),
    } as const;

    const conflicted = await replanRayenStructure(
      makeJulyRecord({
        H1C2: {
          ...occupied.patient,
          clinicalEpisodeId: 'different-episode',
          rut: '11111111-1',
        },
      }),
      evidence,
      dependencies
    );
    expect(conflicted.conflicts.length).toBeGreaterThan(0);

    const replanned = await replanRayenStructure(makeJulyRecord({}), evidence, dependencies);

    expect(replanned.conflicts).toHaveLength(0);
    expect(replanned.admissions).toHaveLength(1);
  });
});

describe('replanRayenStructureClosedMotherCrib', () => {
  const baseRow: EgresoReportRow = {
    encounterId: '',
    run: MOTHER_RUN,
    patientName: '',
    bedLabel: 'H5C1',
    servicio: 'Ginecobstetricia',
    edad: '18',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '02-09-2026 10:00',
    exactEpisodeVerification: 'unverified',
  };
  const motherRow: EgresoReportRow = { ...baseRow, patientName: 'Torol Corivama Vovipevi Linava' };
  const cribRow: EgresoReportRow = {
    ...baseRow,
    patientName: 'Rn De Torol Vovipevi Linava',
    edad: '0',
  };

  describe('replanRayenStructure — madre y RN cerrados en Ficha, lookup confirma ambos', () => {
    it('una sola alta de la madre, el RN sale con su episodio exacto y no queda conflicto redundante', async () => {
      const record = makeRecord({ H5C1: makeMotherWithCrib() });
      const snapshot = snapshotOf([
        closedEncounter(makeMotherEncounter()),
        closedEncounter(makeCribEncounter()),
      ]);

      const diff = await runReplanPipeline(
        record,
        snapshot,
        [motherRow, cribRow],
        ['1001', '1002']
      );

      expect(diff.discharges.map(d => `${d.bedId}:${d.encounterId}:${d.kind}/${d.status}`)).toEqual(
        ['H5C1:1001:alta/Vivo']
      );
      const newbornEgresos = (diff.reportEgresos ?? []).filter(e => e.encounterId === '1002');
      expect(newbornEgresos).toHaveLength(1);
      expect(diff.conflicts.filter(c => c.reason.includes('quedó sin vincular'))).toEqual([]);
      expect(diff.summary.conflicts).toBe(diff.conflicts.length);

      const applied = applyCensusImportDiff(record, diff, createApplyCtx());
      expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
      const motherRecords = applied.record.discharges.filter(
        d => d.clinicalEpisodeId === '1001' && !d.isNested
      );
      expect(motherRecords).toHaveLength(1);
      const newbornRecords = applied.record.discharges.filter(d => d.clinicalEpisodeId === '1002');
      expect(newbornRecords).toHaveLength(1);
      expect(newbornRecords[0]?.isNested).toBe(true);
      expect(applied.skipped).toEqual([]);
    });

    it('madre confirmada por fila verificada del informe y RN por el lookup: sin update huérfano sobre la cama desocupada', async () => {
      const record = makeRecord({ H5C1: makeMotherWithCrib() });
      const snapshot = snapshotOf([
        closedEncounter(makeMotherEncounter()),
        closedEncounter(makeCribEncounter()),
      ]);
      const verifiedMotherRow: EgresoReportRow = {
        ...motherRow,
        encounterId: '1001',
        exactEpisodeVerification: 'verified',
      };

      const diff = await runReplanPipeline(record, snapshot, [verifiedMotherRow], ['1002']);

      expect(diff.maternalDischargeReviews ?? []).toEqual([]);
      expect(diff.discharges.map(d => `${d.bedId}:${d.encounterId}`)).toEqual(['H5C1:1001']);
      expect((diff.reportEgresos ?? []).some(e => e.encounterId === '1002')).toBe(true);
      expect(diff.updates.filter(u => u.bedId === 'H5C1')).toEqual([]);
      const applied = applyCensusImportDiff(record, diff, createApplyCtx());
      expect(applied.skipped).toEqual([]);
      expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
    });

    it('si el lookup confirma solo a la madre, el RN cerrado conserva la revisión (no se pierde en silencio)', async () => {
      const record = makeRecord({ H5C1: makeMotherWithCrib() });
      const snapshot = snapshotOf([
        closedEncounter(makeMotherEncounter()),
        closedEncounter(makeCribEncounter()),
      ]);

      const diff = await runReplanPipeline(record, snapshot, [motherRow, cribRow], ['1001']);

      expect(diff.discharges).toEqual([]);
      expect(diff.maternalDischargeReviews).toEqual([
        expect.objectContaining({
          motherBedId: 'H5C1',
          motherEpisodeId: '1001',
          newbornEpisodeId: '1002',
        }),
      ]);
      expect((diff.reportEgresos ?? []).some(e => e.encounterId === '1002')).toBe(false);
      expect(diff.conflicts.filter(c => c.reason.includes('quedó sin vincular'))).toHaveLength(1);
    });

    it('aplica resultados del lookup antes de trazabilidad y evita descargar flujo innecesario para ocupantes ya egresados', async () => {
      const occupant = makeMotherEncounter({
        encounterId: '1001',
        run: MOTHER_RUN,
        room: 'H5',
        bed: 'C1',
      });
      const replacement = makeMotherEncounter({
        encounterId: '2002',
        run: '222222222',
        firstGivenName: 'Entrante',
        room: 'H5',
        bed: 'C1',
      });
      const record = makeRecord({
        H5C1: makePatient({
          bedId: 'H5C1',
          patientName: 'Torol Corivama Vovipevi Linava',
          rut: MOTHER_RUN,
          clinicalEpisodeId: '1001',
          admissionDate: '2026-08-31',
          admissionTime: '08:00',
        }),
      });
      const fetchPatientFlowReport = vi
        .fn()
        .mockResolvedValue({ base64: '', error: 'unavailable' });
      const repository = {
        getForDate: vi.fn().mockResolvedValue(null),
        getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
      } as unknown as DailyRecordRepositoryPort;
      const diff = await replanRayenStructure(
        record,
        {
          sourceSnapshot: snapshotOf([closedEncounter(occupant), replacement]),
          egresoRows: [],
          reportDate: '2026-09-02',
          isHistoricalDay: false,
          invalidEpisodeIds: new Set<string>(),
        },
        {
          dailyRecord: repository,
          isAdmin: false,
          fetchPatientFlowReport,
          fetchStatisticalDischarge: vi
            .fn()
            .mockResolvedValue({ base64: '', error: 'unavailable' }),
          lookupEgresos: vi.fn().mockResolvedValue([
            {
              run: MOTHER_RUN,
              encounterId: '1001',
              egreso: {
                hasAdministrativeDischarge: true,
                hasMedicalDischarge: true,
                hasNurseDischarge: true,
                dateDischarge: '2026-09-02T10:00:00',
                dischargeDestinationName: 'Domicilio',
              },
            },
          ]),
        }
      );

      expect(fetchPatientFlowReport).not.toHaveBeenCalled();
      expect(diff.discharges.map(d => `${d.bedId}:${d.encounterId}`)).toEqual(['H5C1:1001']);
      expect(diff.admissions.map(a => `${a.bedId}:${a.patient.clinicalEpisodeId}`)).toEqual([
        'H5C1:2002',
      ]);
      expect(diff.conflicts).toEqual([]);
    });
  });
});

describe('replanRayenStructureCribConflict', () => {
  describe('replanRayenStructure — cierre seguro ante conflicto de cuna', () => {
    it('gemelos apuntando a la cama de la madre + alta de la madre por lookup: el alta no se construye y la cama se conserva', async () => {
      const record = makeRecord({ H5C1: makeMotherWithCrib() });
      const snapshot = snapshotOf([
        closedEncounter(makeMotherEncounter()),
        makeCribEncounter('1002'),
        makeCribEncounter('1003', 'Rn 2 De Torol'),
      ]);

      const diff = await runReplanPipeline(record, snapshot, [], ['1001']);

      expect(diff.discharges).toEqual([]);
      const cribConflicts = diff.conflicts.filter(
        c => c.scope === 'clinical-crib' && c.bedId === 'H5C1'
      );
      expect(cribConflicts.length).toBeGreaterThan(0);
      const blocked = diff.conflicts.filter(c => c.reason.includes('la cuna de H5C1'));
      expect(blocked).toHaveLength(1);
      expect(blocked[0]).toMatchObject({ bedId: 'H5C1', rut: MOTHER_RUN });

      const applied = applyCensusImportDiff(record, diff, createApplyCtx());
      expect(applied.record.beds.H5C1?.patientName).toBe('Torol Corivama Vovipevi Linava');
      expect(applied.record.beds.H5C1?.clinicalCrib?.clinicalEpisodeId).toBe('1002');
      expect(applied.record.discharges).toEqual([]);
      expect(blocked[0]?.code).toBe('crib-conflict-blocks-discharge');
    });

    it('madre trasladada en Ficha (H5C1→H5C2) + gemelos en H5C1 + fila verificada: la cuna NO se promueve a la cama destino', async () => {
      const record = makeRecord({ H5C1: makeMotherWithCrib() });
      const snapshot = snapshotOf([
        makeMotherEncounter({ bed: 'C2' }),
        makeCribEncounter('1002'),
        makeCribEncounter('1003', 'Rn 2 De Torol'),
      ]);
      const verifiedMotherRow: EgresoReportRow = {
        encounterId: '1001',
        run: MOTHER_RUN,
        patientName: 'Torol Corivama Vovipevi Linava',
        bedLabel: 'H5C2',
        servicio: 'Ginecobstetricia',
        edad: '18',
        destino: 'Domicilio',
        motivo: 'Alta hospitalaria',
        fechaEgreso: '02-09-2026 10:00',
        exactEpisodeVerification: 'verified',
      };

      const diff = await runReplanPipeline(record, snapshot, [verifiedMotherRow], []);

      expect(diff.discharges).toEqual([]);
      expect(diff.admissions).toEqual([]);
      expect(diff.conflicts.filter(c => c.code === 'crib-conflict-blocks-discharge')).toHaveLength(
        1
      );

      const applied = applyCensusImportDiff(record, diff, createApplyCtx());
      expect(applied.record.beds.H5C1?.clinicalCrib?.clinicalEpisodeId).toBe('1002');
      expect(applied.record.beds.H5C2).toBeUndefined();
    });
  });

  describe('replanRayenStructure — fila sin episodio con otro episodio del día y lookup exacto', () => {
    const buildReadmissionRecord = () =>
      makeRecord(
        {
          H4C1: makePatient({
            bedId: 'H4C1',
            patientName: 'Zoila Reingreso',
            rut: '22.222.222-2',
            clinicalEpisodeId: '2002',
            admissionDate: '2026-09-02',
            admissionTime: '06:00',
          }),
        },
        {
          cma: [
            {
              id: 'cma-1',
              rut: '22.222.222-2',
              patientName: 'Zoila Reingreso',
              clinicalEpisodeId: '2001',
              bedId: 'R1',
            } as never,
          ],
        }
      );

    const readmissionRow: EgresoReportRow = {
      encounterId: '',
      run: '22.222.222-2',
      patientName: 'Zoila Reingreso',
      bedLabel: 'H4C1',
      servicio: 'Medicina',
      edad: '40',
      destino: 'Domicilio',
      motivo: 'Alta hospitalaria',
      fechaEgreso: '02-09-2026 22:00',
    };

    it('el egreso confirmado por episodio descarta el conflicto «no identifica el episodio activo»', async () => {
      const diff = await runReplanPipeline(
        buildReadmissionRecord(),
        snapshotOf([]),
        [readmissionRow],
        ['2002']
      );

      expect(diff.discharges.map(d => `${d.bedId}:${d.encounterId}`)).toEqual(['H4C1:2002']);
      expect(
        diff.conflicts.filter(c => c.reason.includes('no identifica el episodio activo'))
      ).toEqual([]);
      expect(diff.summary.conflicts).toBe(diff.conflicts.length);
    });

    it('sin egreso confirmado, el conflicto se conserva con su etiqueta', async () => {
      const record = buildReadmissionRecord();
      const diff = await runReplanPipeline(record, snapshotOf([]), [readmissionRow], []);

      expect(diff.discharges).toEqual([]);
      const gated = diff.conflicts.filter(c =>
        c.reason.includes('no identifica el episodio activo')
      );
      expect(gated).toHaveLength(1);
      expect(gated[0]?.code).toBe('episode-less-report-row');

      const tripled = await runReplanPipeline(
        record,
        snapshotOf([]),
        [readmissionRow, readmissionRow, readmissionRow],
        ['2002']
      );
      const kept = tripled.conflicts.filter(c =>
        c.reason.includes('no identifica el episodio activo')
      );
      expect(kept).toHaveLength(1);
      expect(kept[0]?.code).toBeUndefined();
    });
  });
});

describe('replanRayenStructureLegacyOccupant', () => {
  const LEGACY_RUN = '11.111.111-1';

  const makeLegacyRecord = (): DailyRecord =>
    makeRecord({
      H4C1: makePatient({
        bedId: 'H4C1',
        patientName: 'Pedro Legacy',
        rut: LEGACY_RUN,
        admissionDate: '2026-08-30',
        admissionTime: '09:00',
      }),
    });

  describe('replanRayenStructure — ocupante sin episodio y fila verificada con episodio', () => {
    it('el conflicto «episodio activo de HHR quedó sin confirmar» aparece una sola vez aunque el informe se aplique dos veces', async () => {
      const verifiedRow: EgresoReportRow = {
        encounterId: '777',
        run: LEGACY_RUN,
        patientName: 'Pedro Legacy',
        bedLabel: 'H4C1',
        servicio: 'Medicina',
        edad: '60',
        destino: 'Domicilio',
        motivo: 'Alta hospitalaria',
        fechaEgreso: '02-09-2026 10:00',
        exactEpisodeVerification: 'verified',
      };

      const diff = await runReplanPipeline(makeLegacyRecord(), snapshotOf([]), [verifiedRow]);

      const unconfirmed = diff.conflicts.filter(conflict =>
        conflict.reason.includes('episodio activo de HHR quedó sin confirmar')
      );
      expect(diff.discharges).toEqual([]);
      expect(unconfirmed).toHaveLength(1);
      expect(unconfirmed[0]).toMatchObject({ bedId: 'H4C1', rut: LEGACY_RUN });
      expect(diff.summary.conflicts).toBe(diff.conflicts.length);
    });
  });

  describe('replanRayenStructure — ocupante manual sin episodio egresa y otro paciente llega a su cama', () => {
    it('el egreso libera la cama y el ingreso retenido se promueve en la misma corrida', async () => {
      const incoming: RayenEncounter = {
        encounterId: '3001',
        run: '33.333.333-3',
        firstGivenName: 'Nuevo',
        firstFamilyName: 'Ingreso',
        birthDate: '1980-01-01',
        administrativeSex: 'Hombre',
        service: 'Área Médico Quirúrgica Indiferenciada',
        room: 'H4',
        bed: 'C1',
        admissionDatetime: '2026-09-02T09:00:00-04:00',
        diagnosis: 'Neumonía',
      };
      const legacyRow: EgresoReportRow = {
        encounterId: '',
        run: LEGACY_RUN,
        patientName: 'Pedro Legacy',
        bedLabel: 'H4C1',
        servicio: 'Medicina',
        edad: '60',
        destino: 'Domicilio',
        motivo: 'Alta hospitalaria',
        fechaEgreso: '02-09-2026 10:00',
      };

      const diff = await runReplanPipeline(makeLegacyRecord(), snapshotOf([incoming]), [legacyRow]);

      expect(diff.discharges.map(d => `${d.bedId}:${d.rut}`)).toEqual([`H4C1:${LEGACY_RUN}`]);
      expect(diff.admissions.map(a => `${a.bedId}:${a.patient.clinicalEpisodeId}`)).toEqual([
        'H4C1:3001',
      ]);
      expect(diff.conflicts.filter(c => c.code === 'occupied-local-bed')).toEqual([]);

      const applied = applyCensusImportDiff(makeLegacyRecord(), diff, createApplyCtx());
      expect(applied.record.beds.H4C1?.clinicalEpisodeId).toBe('3001');
      expect(applied.record.discharges.map(d => d.rut)).toEqual([LEGACY_RUN]);
      expect(applied.skipped).toEqual([]);
    });
  });
});
