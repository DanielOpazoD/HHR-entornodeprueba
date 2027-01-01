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
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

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

  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-07-28T20:00:00-06:00',
    facilityId: 1342,
    encounters: [encounter],
    isComplete: true,
  };

  const makeRecord = (beds: DailyRecord['beds']): DailyRecord =>
    ({
      date: '2026-07-28',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-07-28T10:00:00.000Z',
    }) as DailyRecord;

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

  describe('replanRayenStructure', () => {
    it.each([false, true])(
      'does not confirm a blank historical census from unavailable population evidence (later live patient: %s)',
      async laterPatient => {
        const record = { ...makeRecord({}), date: '2026-07-01' };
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
        ...makeRecord({}),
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
        const current = makeRecord({ H1C2: patient });
        const previous = { ...makeRecord({}), date: '2026-07-27' };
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
        await replanRayenStructure(makeRecord({}), evidence, {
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
      const current = makeRecord({ [bedId]: { ...mapped.patient, documentManualOverride: true } });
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
      const moving = makeRecord({ R1: { ...mapped.patient, bedId: 'R1' } });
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

      // The replan maps the capture «now», so the age it reports is today's. The clock is pinned
      // to the day of the capture: on the real clock the patient (born on 1 January) turned a
      // year older in 2027 and the unchanged bed became an update.
      const captureDay = new Date('2026-07-28T12:00:00-06:00');
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(captureDay);
      try {
        const initial = await replanRayenStructure(makeRecord({}), evidence, dependencies);
        expect(initial.admissions).toHaveLength(1);

        const mapped = rayenToPatientData(encounter, captureDay);
        const fresh = await replanRayenStructure(
          makeRecord({ [mapped.bedId ?? 'H1C2']: mapped.patient }),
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
        makeRecord({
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

      const replanned = await replanRayenStructure(makeRecord({}), evidence, dependencies);

      expect(replanned.conflicts).toHaveLength(0);
      expect(replanned.admissions).toHaveLength(1);
    });
  });
});

describe('replanRayenStructureClosedMotherCrib', () => {
  // Regresión a nivel de pipeline (auditoría del 02-09, candidato ALTO): madre y RN
  // CERRADOS en Ficha (epicrisis hecha, aún listados), informe de GC con dos filas del
  // mismo RUN y lookup exacto que confirma ambos episodios. `findOccupiedBed` caía al
  // RUN para la fila del RN (episodio de la CUNA) y construía un SEGUNDO egreso de la
  // madre en la misma cama: alta duplicada en la estadística, RN sin egreso y conflicto
  // «quedó sin vincular» conservado.

  const MOTHER_RUN = '10.000.116-0';

  const patient = (overrides: Partial<DailyRecord['beds'][string]>): DailyRecord['beds'][string] =>
    ({ ...EMPTY_PATIENT, ...overrides }) as DailyRecord['beds'][string];

  const motherWithCrib = (): DailyRecord['beds'][string] =>
    patient({
      bedId: 'H5C1',
      patientName: 'Torol Corivama Vovipevi Linava',
      rut: MOTHER_RUN,
      clinicalEpisodeId: '1001',
      admissionDate: '2026-08-31',
      admissionTime: '10:00',
      biologicalSex: 'Femenino',
      clinicalCrib: patient({
        bedId: 'H5C1',
        bedMode: 'Cuna',
        patientName: 'Rn De Torol Vovipevi Linava',
        rut: MOTHER_RUN,
        clinicalEpisodeId: '1002',
        admissionDate: '2026-08-31',
      }),
    });

  const makeRecord = (beds: DailyRecord['beds']): DailyRecord =>
    ({
      date: '2026-09-02',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-02T10:00:00.000Z',
    }) as DailyRecord;

  const encounter = (overrides: Partial<RayenEncounter>): RayenEncounter => ({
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

  const cribEncounter = (): RayenEncounter =>
    encounter({
      encounterId: '1002',
      firstGivenName: 'Rn De Torol',
      birthDate: '2026-08-31',
      room: 'Cunas',
      bed: 'CH5C1',
      clinicalCribParentBedId: 'H5C1',
      admissionDatetime: '2026-08-31T13:00:00-04:00',
    });

  const closed = (source: RayenEncounter): RayenEncounter => ({
    ...source,
    hasMedicalDischarge: true,
    hasNurseDischarge: true,
  });

  const snapshotOf = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-09-02T12:00:00-06:00',
    facilityId: 1342,
    encounters,
    isComplete: true,
  });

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

  const runPipeline = async (
    record: DailyRecord,
    snapshot: RayenCensusSnapshot,
    rows: EgresoReportRow[],
    lookupConfirms: string[]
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

  describe('replanRayenStructure — madre y RN cerrados en Ficha, lookup confirma ambos', () => {
    it('una sola alta de la madre, el RN sale con su episodio exacto y no queda conflicto redundante', async () => {
      const record = makeRecord({ H5C1: motherWithCrib() });
      const snapshot = snapshotOf([closed(encounter({})), closed(cribEncounter())]);

      const diff = await runPipeline(record, snapshot, [motherRow, cribRow], ['1001', '1002']);

      expect(diff.discharges.map(d => `${d.bedId}:${d.encounterId}:${d.kind}/${d.status}`)).toEqual(
        ['H5C1:1001:alta/Vivo']
      );
      const newbornEgresos = (diff.reportEgresos ?? []).filter(e => e.encounterId === '1002');
      expect(newbornEgresos).toHaveLength(1);
      expect(diff.conflicts.filter(c => c.reason.includes('quedó sin vincular'))).toEqual([]);
      expect(diff.summary.conflicts).toBe(diff.conflicts.length);

      const applied = applyCensusImportDiff(record, diff, {
        idFactory: (() => {
          let n = 0;
          return () => `id-${++n}`;
        })(),
        now: new Date('2026-09-02T15:00:00'),
        syncRunId: 'test',
      });
      expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
      const motherRecords = applied.record.discharges.filter(
        d => d.clinicalEpisodeId === '1001' && !d.isNested
      );
      expect(motherRecords).toHaveLength(1);
      // El RN nunca ocupó una cama independiente: su registro es anidado y no suma egreso
      // estadístico (misma regla que la alta asociada).
      const newbornRecords = applied.record.discharges.filter(d => d.clinicalEpisodeId === '1002');
      expect(newbornRecords).toHaveLength(1);
      expect(newbornRecords[0]?.isNested).toBe(true);
      expect(applied.skipped).toEqual([]);
    });

    it('madre confirmada por fila verificada del informe y RN por el lookup: sin update huérfano sobre la cama desocupada', async () => {
      const record = makeRecord({ H5C1: motherWithCrib() });
      const snapshot = snapshotOf([closed(encounter({})), closed(cribEncounter())]);
      const verifiedMotherRow: EgresoReportRow = {
        ...motherRow,
        encounterId: '1001',
        exactEpisodeVerification: 'verified',
      };

      const diff = await runPipeline(record, snapshot, [verifiedMotherRow], ['1002']);

      expect(diff.maternalDischargeReviews ?? []).toEqual([]);
      expect(diff.discharges.map(d => `${d.bedId}:${d.encounterId}`)).toEqual(['H5C1:1001']);
      expect((diff.reportEgresos ?? []).some(e => e.encounterId === '1002')).toBe(true);
      expect(diff.updates.filter(u => u.bedId === 'H5C1')).toEqual([]);
      const applied = applyCensusImportDiff(record, diff, {
        idFactory: (() => {
          let n = 0;
          return () => `id-${++n}`;
        })(),
        now: new Date('2026-09-02T15:00:00'),
        syncRunId: 'test',
      });
      expect(applied.skipped).toEqual([]);
      expect(applied.record.beds.H5C1).toEqual(createEmptyPatient('H5C1'));
    });

    it('si el lookup confirma solo a la madre, el RN cerrado conserva la revisión (no se pierde en silencio)', async () => {
      const record = makeRecord({ H5C1: motherWithCrib() });
      const snapshot = snapshotOf([closed(encounter({})), closed(cribEncounter())]);

      const diff = await runPipeline(record, snapshot, [motherRow, cribRow], ['1001']);

      // Sin alta administrativa confirmada del RN, la salida materna queda en revisión explícita.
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
      const occupant = encounter({
        encounterId: '1001',
        run: MOTHER_RUN,
        room: 'H5',
        bed: 'C1',
      });
      const replacement = encounter({
        encounterId: '2002',
        run: '222222222',
        firstGivenName: 'Entrante',
        room: 'H5',
        bed: 'C1',
      });
      const record = makeRecord({
        H5C1: {
          ...EMPTY_PATIENT,
          bedId: 'H5C1',
          patientName: 'Torol Corivama Vovipevi Linava',
          rut: MOTHER_RUN,
          clinicalEpisodeId: '1001',
          admissionDate: '2026-08-31',
          admissionTime: '08:00',
        },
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
          sourceSnapshot: snapshotOf([closed(occupant), replacement]),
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
