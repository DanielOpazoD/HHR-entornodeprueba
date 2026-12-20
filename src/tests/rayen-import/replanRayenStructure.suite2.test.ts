import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

describe('replanRayenStructureCribConflict', () => {
  // Auditoría del 02-09, candidatos 3 y 4, a nivel del pipeline real:
  // (3) alta de la madre confirmada por lookup mientras la cuna de su cama tiene un
  //     conflicto pendiente (gemelos): aplicarla vaciaba la cama entera y el RN quedaba
  //     sin ningún movimiento → cierre seguro: el alta no se construye y queda un
  //     conflicto con cama.
  // (4) fila sin episodio de un RUN con otro episodio movido el mismo día + lookup que
  //     confirma el episodio activo: el conflicto «no identifica el episodio activo»
  //     sobrevivía al egreso → redundante, se descarta.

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

  const makeRecord = (beds: DailyRecord['beds'], extra: Partial<DailyRecord> = {}): DailyRecord =>
    ({
      date: '2026-09-02',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-02T10:00:00.000Z',
      ...extra,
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

  const cribEncounter = (encounterId: string, firstGivenName = 'Rn De Torol'): RayenEncounter =>
    encounter({
      encounterId,
      firstGivenName,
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

  const applyCtx = () => ({
    idFactory: (() => {
      let n = 0;
      return () => `id-${++n}`;
    })(),
    now: new Date('2026-09-02T15:00:00'),
    syncRunId: 'test',
  });

  describe('replanRayenStructure — cierre seguro ante conflicto de cuna', () => {
    it('gemelos apuntando a la cama de la madre + alta de la madre por lookup: el alta no se construye y la cama se conserva', async () => {
      const record = makeRecord({ H5C1: motherWithCrib() });
      const snapshot = snapshotOf([
        closed(encounter({})),
        cribEncounter('1002'),
        cribEncounter('1003', 'Rn 2 De Torol'),
      ]);

      const diff = await runPipeline(record, snapshot, [], ['1001']);

      expect(diff.discharges).toEqual([]);
      const cribConflicts = diff.conflicts.filter(
        c => c.scope === 'clinical-crib' && c.bedId === 'H5C1'
      );
      expect(cribConflicts.length).toBeGreaterThan(0);
      const blocked = diff.conflicts.filter(c => c.reason.includes('la cuna de H5C1'));
      expect(blocked).toHaveLength(1);
      expect(blocked[0]).toMatchObject({ bedId: 'H5C1', rut: MOTHER_RUN });

      const applied = applyCensusImportDiff(record, diff, applyCtx());
      expect(applied.record.beds.H5C1?.patientName).toBe('Torol Corivama Vovipevi Linava');
      expect(applied.record.beds.H5C1?.clinicalCrib?.clinicalEpisodeId).toBe('1002');
      expect(applied.record.discharges).toEqual([]);
      expect(blocked[0]?.code).toBe('crib-conflict-blocks-discharge');
    });

    it('madre trasladada en Ficha (H5C1→H5C2) + gemelos en H5C1 + fila verificada: la cuna NO se promueve a la cama destino', async () => {
      // Revisión adversarial de #316: la promoción usaba la cama planificada y el
      // bloqueo la cama actual → RN duplicado (cuna anidada en H5C1 y principal en H5C2).
      const record = makeRecord({ H5C1: motherWithCrib() });
      const snapshot = snapshotOf([
        encounter({ bed: 'C2' }),
        cribEncounter('1002'),
        cribEncounter('1003', 'Rn 2 De Torol'),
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

      const diff = await runPipeline(record, snapshot, [verifiedMotherRow], []);

      expect(diff.discharges).toEqual([]);
      expect(diff.admissions).toEqual([]);
      expect(diff.conflicts.filter(c => c.code === 'crib-conflict-blocks-discharge')).toHaveLength(
        1
      );

      const applied = applyCensusImportDiff(record, diff, applyCtx());
      expect(applied.record.beds.H5C1?.clinicalCrib?.clinicalEpisodeId).toBe('1002');
      expect(applied.record.beds.H5C2).toBeUndefined();
    });
  });

  describe('replanRayenStructure — fila sin episodio con otro episodio del día y lookup exacto', () => {
    it('el egreso confirmado por episodio descarta el conflicto «no identifica el episodio activo»', async () => {
      const record = makeRecord(
        {
          H4C1: patient({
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
      const row: EgresoReportRow = {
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

      const diff = await runPipeline(record, snapshotOf([]), [row], ['2002']);

      expect(diff.discharges.map(d => `${d.bedId}:${d.encounterId}`)).toEqual(['H4C1:2002']);
      expect(
        diff.conflicts.filter(c => c.reason.includes('no identifica el episodio activo'))
      ).toEqual([]);
      expect(diff.summary.conflicts).toBe(diff.conflicts.length);
    });

    it('sin egreso confirmado, el conflicto se conserva con su etiqueta', async () => {
      const record = makeRecord(
        {
          H4C1: patient({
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
      const row: EgresoReportRow = {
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

      const diff = await runPipeline(record, snapshotOf([]), [row], []);

      expect(diff.discharges).toEqual([]);
      const gated = diff.conflicts.filter(c =>
        c.reason.includes('no identifica el episodio activo')
      );
      expect(gated).toHaveLength(1);
      expect(gated[0]?.code).toBe('episode-less-report-row');

      // Valla de gemelos: con más filas de hoy del mismo RUN de las que la cama
      // explica, el conflicto se conserva sin etiqueta (no puede descartarse).
      const tripled = await runPipeline(record, snapshotOf([]), [row, row, row], ['2002']);
      const kept = tripled.conflicts.filter(c =>
        c.reason.includes('no identifica el episodio activo')
      );
      expect(kept).toHaveLength(1);
      expect(kept[0]?.code).toBeUndefined();
    });
  });
});

describe('replanRayenStructureLegacyOccupant', () => {
  // Auditoría del 02-09: `applyEgresoReport` corre dos veces sobre el mismo diff
  // (informe y, si nada cambió entre medio, otra vez antes del lookup). Un conflicto
  // rederivado en cada pasada se contaba doble («episodio activo de HHR quedó sin
  // confirmar» ×2), bloqueaba la etapa clínica de la cama y dejaba la corrida
  // «Parcial» por un único motivo. Realista con ingresos manuales sin episodio.

  const RUN = '11.111.111-1';

  const legacyOccupant = (): DailyRecord['beds'][string] =>
    ({
      ...EMPTY_PATIENT,
      bedId: 'H4C1',
      patientName: 'Pedro Legacy',
      rut: RUN,
      admissionDate: '2026-08-30',
      admissionTime: '09:00',
    }) as DailyRecord['beds'][string];

  const makeRecord = (): DailyRecord =>
    ({
      date: '2026-09-02',
      beds: { H4C1: legacyOccupant() },
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-02T10:00:00.000Z',
    }) as DailyRecord;

  const emptySnapshot = (): RayenCensusSnapshot => ({
    capturedAt: '2026-09-02T12:00:00-06:00',
    facilityId: 1342,
    encounters: [],
    isComplete: true,
  });

  const verifiedRow: EgresoReportRow = {
    encounterId: '777',
    run: RUN,
    patientName: 'Pedro Legacy',
    bedLabel: 'H4C1',
    servicio: 'Medicina',
    edad: '60',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '02-09-2026 10:00',
    exactEpisodeVerification: 'verified',
  };

  const runPipeline = async (rows: EgresoReportRow[]) => {
    const repository = {
      getForDate: vi.fn().mockResolvedValue(null),
      getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
    } as unknown as DailyRecordRepositoryPort;
    return replanRayenStructure(
      makeRecord(),
      {
        sourceSnapshot: emptySnapshot(),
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
        lookupEgresos: vi.fn().mockResolvedValue([]),
      }
    );
  };

  describe('replanRayenStructure — ocupante sin episodio y fila verificada con episodio', () => {
    it('el conflicto «episodio activo de HHR quedó sin confirmar» aparece una sola vez aunque el informe se aplique dos veces', async () => {
      const diff = await runPipeline([verifiedRow]);

      const unconfirmed = diff.conflicts.filter(conflict =>
        conflict.reason.includes('episodio activo de HHR quedó sin confirmar')
      );
      expect(diff.discharges).toEqual([]);
      expect(unconfirmed).toHaveLength(1);
      expect(unconfirmed[0]).toMatchObject({ bedId: 'H4C1', rut: RUN });
      expect(diff.summary.conflicts).toBe(diff.conflicts.length);
    });
  });
});

describe('replanRayenStructureLegacyOccupantRelease', () => {
  // Auditoría del 02-09, candidato 5: un ocupante ingresado a mano (sin episodio)
  // egresa por el informe de Gestión de Camas mientras Ficha ya lista a otro
  // paciente en esa cama. El egreso no traía episodio y el ingreso retenido sí:
  // la comparación quedaba «unknown», la cama se vaciaba y el ingreso seguía
  // bloqueado («ya está ocupada por Pedro Legacy») hasta la siguiente corrida.

  const LEGACY_RUN = '11.111.111-1';

  const makeRecord = (): DailyRecord =>
    ({
      date: '2026-09-02',
      beds: {
        H4C1: {
          ...EMPTY_PATIENT,
          bedId: 'H4C1',
          patientName: 'Pedro Legacy',
          rut: LEGACY_RUN,
          admissionDate: '2026-08-30',
          admissionTime: '09:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-02T10:00:00.000Z',
    }) as DailyRecord;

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

  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-09-02T12:00:00-06:00',
    facilityId: 1342,
    encounters: [incoming],
    isComplete: true,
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

  const runPipeline = async () => {
    const repository = {
      getForDate: vi.fn().mockResolvedValue(null),
      getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
    } as unknown as DailyRecordRepositoryPort;
    return replanRayenStructure(
      makeRecord(),
      {
        sourceSnapshot: snapshot,
        egresoRows: [legacyRow],
        reportDate: '2026-09-02',
        isHistoricalDay: false,
        invalidEpisodeIds: new Set<string>(),
      },
      {
        dailyRecord: repository,
        isAdmin: false,
        fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
        fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
        lookupEgresos: vi.fn().mockResolvedValue([]),
      }
    );
  };

  describe('replanRayenStructure — ocupante manual sin episodio egresa y otro paciente llega a su cama', () => {
    it('el egreso libera la cama y el ingreso retenido se promueve en la misma corrida', async () => {
      const diff = await runPipeline();

      expect(diff.discharges.map(d => `${d.bedId}:${d.rut}`)).toEqual([`H4C1:${LEGACY_RUN}`]);
      expect(diff.admissions.map(a => `${a.bedId}:${a.patient.clinicalEpisodeId}`)).toEqual([
        'H4C1:3001',
      ]);
      expect(diff.conflicts.filter(c => c.code === 'occupied-local-bed')).toEqual([]);

      const applied = applyCensusImportDiff(makeRecord(), diff, {
        idFactory: (() => {
          let n = 0;
          return () => `id-${++n}`;
        })(),
        now: new Date('2026-09-02T15:00:00'),
        syncRunId: 'test',
      });
      expect(applied.record.beds.H4C1?.clinicalEpisodeId).toBe('3001');
      expect(applied.record.discharges.map(d => d.rut)).toEqual([LEGACY_RUN]);
      expect(applied.skipped).toEqual([]);
    });
  });
});
