import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { prepareRayenStructuralPlan } from '@/features/rayen-import/workflow/prepareRayenStructuralPlan';
import {
  collectSafeClinicalEpisodeIds,
  describeStructuralConflicts,
} from '@/features/rayen-import/domain/rayenCensusPersistenceGuard';
import { parseAdmissionVitalSigns } from '@/features/rayen-import/mapping/parseAdmissionVitalSigns';
import { parseClinicalAlerts } from '@/features/rayen-import/mapping/parseClinicalAlerts';
import { parseClinicalPanel } from '@/features/rayen-import/mapping/parseClinicalPanel';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { Specialty } from '@/types/domain/patientClassification';
import { describe, expect, it, vi } from 'vitest';

describe('orphanClinicalCribPlacement', () => {
  const REFERENCE = new Date('2026-07-22T12:00:00-06:00');

  const makeRecord = (beds: Record<string, PatientData> = {}): DailyRecord => ({
    date: '2026-07-22',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const makeEncounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'RN-NEO1',
    run: '',
    firstGivenName: 'RN de Camila',
    firstFamilyName: 'Soto',
    birthDate: '2026-07-22',
    admissionDatetime: '2026-07-22T09:00:00-06:00',
    service: 'Cunas',
    room: 'Cunas',
    bed: 'CNEO1',
    clinicalCribParentBedId: 'NEO1',
    diagnosis: 'Recién nacido en observación',
    ...overrides,
  });

  const snapshotOf = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-07-22T12:00:00-06:00',
    facilityId: 1342,
    encounters,
  });

  const seed = (encounter: RayenEncounter): PatientData =>
    rayenToPatientData(encounter, REFERENCE).patient;

  describe('orphan clinical crib placement', () => {
    it('admits an unattached NEO1 crib as the principal occupant of the physical bed', () => {
      const newborn = makeEncounter();
      const current = makeRecord();
      const diff = reconcileCensus(current, snapshotOf([newborn]), { reference: REFERENCE });
      const applied = applyCensusImportDiff(current, diff, {
        idFactory: () => 'unused',
        now: REFERENCE,
        syncRunId: 'orphan-crib',
      });

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.admissions).toEqual([
        expect.objectContaining({
          bedId: 'NEO1',
          patient: expect.objectContaining({
            clinicalEpisodeId: 'RN-NEO1',
            bedMode: 'Cuna',
            specialty: Specialty.PEDIATRIA,
          }),
        }),
      ]);
      expect(diff.admissions[0].patient.clinicalCrib).toBeUndefined();
      expect(applied.record.beds.NEO1).toMatchObject({
        clinicalEpisodeId: 'RN-NEO1',
        bedMode: 'Cuna',
      });
    });

    it('keeps the newborn nested when Eloisa also reports a mother in NEO1', () => {
      const mother = makeEncounter({
        encounterId: 'MOTHER-NEO1',
        run: '100001314',
        firstGivenName: 'Camila',
        firstFamilyName: 'Soto',
        birthDate: '1990-01-01',
        administrativeSex: 'Mujer',
        service: 'Área Médico Quirúrgica Indiferenciada',
        room: 'Neo 1',
        bed: 'NEO1',
        clinicalCribParentBedId: undefined,
      });
      const diff = reconcileCensus(makeRecord(), snapshotOf([makeEncounter(), mother]), {
        reference: REFERENCE,
      });

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.admissions).toEqual([
        expect.objectContaining({
          bedId: 'NEO1',
          patient: expect.objectContaining({
            clinicalEpisodeId: 'MOTHER-NEO1',
            clinicalCrib: expect.objectContaining({ clinicalEpisodeId: 'RN-NEO1' }),
          }),
        }),
      ]);
    });

    it('does not restore an orphan crib already represented by an HHR discharge', () => {
      const newborn = makeEncounter();
      const current = makeRecord();
      current.discharges = [
        {
          rut: newborn.run,
          clinicalEpisodeId: newborn.encounterId,
        } as DailyRecord['discharges'][number],
      ];

      const diff = reconcileCensus(current, snapshotOf([newborn]), { reference: REFERENCE });

      expect(diff.admissions).toHaveLength(0);
      expect(diff.updates).toHaveLength(0);
      expect(diff.moves).toHaveLength(0);
      expect(diff.conflicts).toHaveLength(0);
    });

    it('does not attach or overwrite when NEO1 has a confirmed incompatible occupant', () => {
      const occupant = makeEncounter({
        encounterId: 'OTHER-NEO1',
        run: '177527531',
        firstGivenName: 'Pedro',
        firstFamilyName: 'Moreno',
        birthDate: '1980-01-01',
        administrativeSex: 'Hombre',
        service: 'Área Médico Quirúrgica Indiferenciada',
        room: 'Neo 1',
        bed: 'NEO1',
        clinicalCribParentBedId: undefined,
      });
      const current = makeRecord({ NEO1: seed(occupant) });
      const diff = reconcileCensus(current, snapshotOf([occupant, makeEncounter()]), {
        reference: REFERENCE,
      });

      expect(diff.admissions).toHaveLength(0);
      expect(diff.updates).toHaveLength(0);
      expect(diff.conflicts).toEqual([
        expect.objectContaining({ bedId: 'NEO1', scope: 'clinical-crib' }),
      ]);
      expect(current.beds.NEO1.clinicalCrib).toBeUndefined();
    });
  });
});

describe('ownEpisodePassportDischarge', () => {
  const D = '2026-08-13';
  const now = new Date('2026-08-13T23:00:00Z');
  const encounter = (run: string, ep: string, admission: string): RayenEncounter =>
    ({
      encounterId: ep,
      run,
      firstGivenName: 'AMALIA',
      firstFamilyName: 'INVENTADA',
      birthDate: '1980-01-01',
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'H5',
      bed: 'C1',
      admissionDatetime: admission,
    }) as RayenEncounter;
  const patient = (e: RayenEncounter): PatientData => ({
    ...rayenToPatientData(e, now).patient,
    clinicalEpisodeId: e.encounterId,
  });
  const recordWith = (date: string, p?: PatientData): DailyRecord =>
    ({
      date,
      beds: p ? { H5C1: p } : {},
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      activeExtraBeds: [],
    }) satisfies DailyRecord;
  const reportRow = (run: string, day: string, time: string): EgresoReportRow => ({
    run,
    patientName: 'AMALIA INVENTADA',
    bedLabel: 'H5C1',
    servicio: 'Hospitalizados',
    edad: '40 años',
    destino: 'Domicilio',
    motivo: 'Alta',
    fechaEgreso: `${day.slice(8, 10)}-${day.slice(5, 7)}-${day.slice(0, 4)} ${time}`,
    correctedDay: day,
    correctedTime: time,
  });
  const EARLY = '2026-08-10T10:00:00-06:00';
  const READMIT = '2026-08-13T09:00:00-06:00';

  type Case = [
    label: string,
    doc: string,
    rowDay: string,
    scenario: 'left' | 'readmitted' | 'stale',
  ];
  const cases: Case[] = [];
  for (const doc of ['12A3456785', '1234567A', '12.345.678-5', 'P123456785', 'AB1234567'])
    cases.push(
      [`${doc} mismo día, salió de Ficha`, doc, D, 'left'],
      [`${doc} día previo, salió de Ficha`, doc, '2026-08-12', 'left'],
      [`${doc} día previo, reingresó hoy (sigue en Ficha)`, doc, '2026-08-12', 'readmitted'],
      [`${doc} día previo, Ficha aún lista ep 1001`, doc, '2026-08-12', 'stale'],
      [`${doc} mismo día, Ficha aún lista ep 1001`, doc, D, 'stale']
    );

  const runScenario = async (
    doc: string,
    rowDay: string,
    scenario: Case[3],
    previousCensus: 'present' | 'missing' = 'present'
  ) => {
    const old = encounter(doc, '1001', EARLY);
    const fresh = encounter(doc, '1003', READMIT);
    const current = recordWith(D, patient(scenario === 'readmitted' ? fresh : old));
    const previous = previousCensus === 'present' ? recordWith('2026-08-12', patient(old)) : null;
    const snapshot: RayenCensusSnapshot = {
      capturedAt: now.toISOString(),
      facilityId: 1342,
      isComplete: true,
      encounters: scenario === 'readmitted' ? [fresh] : scenario === 'stale' ? [old] : [],
    };
    const repository = {
      getAuthoritativeForDate: vi.fn(async () => previous),
      getForDate: vi.fn().mockResolvedValue(null),
      getLocalForDateWithMeta: vi.fn().mockResolvedValue({
        record: null,
        hasPendingWrites: false,
        hasPendingWritesForDate: false,
        writeState: 'none',
      }),
    } as unknown as DailyRecordRepositoryPort;
    // Eloísa confirma el alta solo del episodio exacto 1001 (dígitos sin episodio: no encontrado).
    const lookupEgresos = vi.fn(async (targets: { run: string; encounterId: string }[]) =>
      targets.map(t =>
        t.encounterId === '1001'
          ? {
              run: t.run,
              encounterId: '1001',
              egreso: {
                id: '1001',
                hasAdministrativeDischarge: true,
                dateDischarge: `${rowDay}T15:00:00-06:00`,
              },
            }
          : { run: t.run, encounterId: '', error: 'not found' }
      )
    );
    const { diff } = await prepareRayenStructuralPlan({
      baseRecord: current,
      planningSnapshot: snapshot,
      bundle: {
        id: 'synthetic',
        startedAt: now.toISOString(),
        completedAt: now.toISOString(),
        facilityId: 1342,
        dateStart: D,
        dateEnd: D,
        fichaMedicoCapturedAt: now.toISOString(),
        gestionCamasCapturedAt: now.toISOString(),
        sourceSkewMs: 0,
        egresoRows: [reportRow(doc, rowDay, '15:00')],
      },
      isHistoricalDay: false,
      invalidEpisodeIds: new Set<string>(),
      reportDate: D,
      dailyRecord: repository,
      isAdmin: false,
      counters: { requests: 0, cacheHits: 0, timeouts: 0 },
      measureEvidence: (operation: () => unknown) => operation(),
      evidenceClient: {
        lookupHospitalizations: vi.fn().mockResolvedValue({ ok: false }),
        lookupEgresos,
        fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
        fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
      },
      extractStatisticalText: vi.fn().mockResolvedValue(''),
    } as never);
    const applied = applyCensusImportDiff(current, diff, {
      now,
      idFactory: () => 'probe-id',
      syncRunId: 'probe',
    }).record;
    const out = {
      targets: lookupEgresos.mock.calls.flatMap(c => c[0].map(t => `${t.run}#${t.encounterId}`)),
      discharges: diff.discharges.map(x => `${x.bedId}|${x.rut}`),
      conflicts: diff.conflicts.map(c => `${c.bedId}|${c.code ?? ''}|${c.reason.slice(0, 50)}`),
      bedAfter: applied.beds.H5C1?.patientName
        ? `${applied.beds.H5C1.patientName} ep=${applied.beds.H5C1.clinicalEpisodeId}`
        : '(vacía)',
      safeEpisodes: collectSafeClinicalEpisodeIds(
        applied,
        describeStructuralConflicts(diff.conflicts)
      ),
      applied: applied.discharges.map(x => `${x.rut}|${x.time}|ep=${x.clinicalEpisodeId ?? ''}`),
    };
    return out;
  };

  describe('verified own-episode discharge preserves readmissions', () => {
    it.each(cases)('%s', async (_label, doc, rowDay, scenario) => {
      const out = await runScenario(doc, rowDay, scenario);
      expect(out).toEqual({
        targets:
          (doc.startsWith('P') || doc.startsWith('AB')) && scenario !== 'readmitted'
            ? []
            : [`${doc}#1001`],
        discharges: scenario === 'readmitted' ? [] : [`H5C1|${doc}`],
        conflicts: [],
        bedAfter: scenario === 'readmitted' ? 'Amalia Inventada ep=1003' : '(vacía)',
        safeEpisodes: scenario === 'readmitted' ? ['1003'] : [],
        applied: scenario !== 'readmitted' && rowDay === D ? [`${doc}|15:00|ep=1001`] : [],
      });
    });

    // A discharge of the previous clinical day is not looked up by digits on main either: when the
    // previous census cannot vouch for it, the readmitted patient is left alone.
    it.each(['12A3456785', '1234567A', '12.345.678-5', 'P123456785'])(
      '%s día previo sin censo previo, reingresó hoy: sin conflicto sobre el episodio activo',
      async doc => {
        expect(await runScenario(doc, '2026-08-12', 'readmitted', 'missing')).toMatchObject({
          discharges: [],
          conflicts: [],
          bedAfter: 'Amalia Inventada ep=1003',
          safeEpisodes: ['1003'],
        });
      }
    );
  });
});

describe('parseAdmissionVitalSigns', () => {
  const form = {
    formCodigo: 'VITAL_SIGNS',
    createDateTime: '13-07-2026 08:02:00 -06:00',
    metaCampList: [
      { id: 'global_Pulso', value: '82' },
      { id: 'global_EscalaDolorEVA', value: '0' },
    ],
  };
  describe('admission vital source coverage', () => {
    it('keeps valid measurements and measured zero', () => {
      const result = parseAdmissionVitalSigns([form]);
      expect(result.unverifiableTime).toBe(false);
      expect(result.vitals[0]).toMatchObject({
        heartRate: 82,
        painEva: 0,
        recordedAt: '13-07-2026 08:02',
      });
    });
    it('detects an undated reading discarded by the general parser before a later dated measurement', () => {
      const result = parseAdmissionVitalSigns([{ ...form, createDateTime: '' }, form]);
      expect(result.vitals).toHaveLength(1);
      expect(result.unverifiableTime).toBe(true);
    });
    it('does not turn empty timestamp-only forms or superseded forms into an undated take', () => {
      expect(
        parseAdmissionVitalSigns([
          { ...form, metaCampList: [] },
          { ...form, archived: true, createDateTime: '' },
        ])
      ).toEqual({ vitals: [], unverifiableTime: false });
    });
    it('does not invent a midnight time for a date-only source measurement', () => {
      expect(
        parseAdmissionVitalSigns([{ ...form, createDateTime: '13-07-2026' }]).unverifiableTime
      ).toBe(true);
    });
    it('marks malformed vital fields as unverifiable rather than empty clinical data', () => {
      expect(parseAdmissionVitalSigns([{ ...form, metaCampList: null }]).unverifiableTime).toBe(
        true
      );
    });
  });
});

describe('parseClinicalAlerts', () => {
  const active = (overrides: Record<string, unknown> = {}) => ({
    guid: 'g-1',
    id: 11,
    observation: 'Nota sintética',
    startDateTime: '2026-09-30T12:16:00.0-05:00',
    endDateTime: null,
    archived: false,
    deleted: false,
    deletedDateTime: null,
    isSigned: true,
    visitor: false,
    authorHealthCarePractitionerName: 'Profesional Sintético',
    authorHealthCarePractitionerRoleName: 'Enfermera(o)',
    ...overrides,
  });

  describe('parseClinicalAlerts', () => {
    it('keeps the active notes Eloísa shows, newest first, on the Rapa Nui clock', () => {
      expect(
        parseClinicalAlerts([
          active(),
          // A mainland-offset instant is converted, not read off its own clock (TIME-02).
          active({ guid: 'g-2', startDateTime: '2026-10-02T09:05:00-03:00', visitor: true }),
        ])
      ).toEqual([
        {
          id: 'g-2',
          text: 'Nota sintética',
          recordedAt: '2026-10-02T07:05',
          author: 'Profesional Sintético',
          role: 'Enfermera(o)',
          visitor: true,
        },
        {
          id: 'g-1',
          text: 'Nota sintética',
          recordedAt: '2026-09-30T12:16',
          author: 'Profesional Sintético',
          role: 'Enfermera(o)',
        },
      ]);
    });

    it.each([
      ['archived', { archived: true }],
      ['deleted', { deleted: true }],
      ['deleted with a date', { deletedDateTime: '2026-10-01T10:00:00-05:00' }],
      ['ended', { endDateTime: '2026-10-01T10:00:00-05:00' }],
      ['an unsigned draft', { isSigned: false }],
    ])('leaves out a note that is %s', (_case, overrides) => {
      expect(parseClinicalAlerts([active(overrides)])).toEqual([]);
    });

    it.each([
      null,
      'x',
      {},
      active({ observation: '   ' }),
      active({ startDateTime: '2026-09-30T12:16:00' }),
      active({ startDateTime: '2026-02-30T12:16:00Z' }),
      active({ deleted: 'false' }),
    ])('cannot verify a list containing an unreadable note, case %#', invalid => {
      expect(parseClinicalAlerts([active(), invalid])).toBeNull();
    });

    it('keeps one copy of a repeated note and falls back to the numeric id', () => {
      const parsed = parseClinicalAlerts([active({ guid: '' }), active({ guid: '' })]);
      expect(parsed?.map(alert => alert.id)).toEqual(['11']);
    });
  });
});

describe('parseClinicalPanelCare', () => {
  describe('parseClinicalPanel — cuidados de enfermería', () => {
    it('groups assigned-care actions by day and makes execution state explicit', () => {
      const panel = parseClinicalPanel([], {
        medicationStates: [],
        carePlanHeaders: [
          {
            scheduledDate: '2026-07-13T00:00:00',
            carePlanBody: [
              {
                entryGuid: 'care-1',
                title: 'Cambio de posición',
                activity: 'Cambio de posición',
                hoursRangeActi: '08:00',
                administrationDate: '2026-07-13T08:12:00',
                user: 'ANA PÉREZ',
                isPerformed: true,
              },
              {
                entryGuid: 'care-2',
                title: 'Aseo y confort',
                isPerformedOutSidePlanning: true,
                administrationDate: '2026-07-13T09:00:00',
              },
              {
                entryGuid: 'care-3',
                title: 'Curación',
                doNotExecute: { reason: 'rechazo' },
              },
            ],
          },
        ],
      });

      expect(panel.careDays[0].label).toBe('13-07-2026');
      expect(panel.careDays[0].actions.map(action => action.status)).toEqual([
        'outside-plan',
        'performed',
        'not-performed',
      ]);
      expect(panel.careDays[0].actions[1]).toMatchObject({
        title: 'Cambio de posición',
        author: 'Ana Pérez',
        schedule: '08:00',
      });
    });

    it('uses the first valid care date', () => {
      const panel = parseClinicalPanel([], {
        medicationStates: [],
        carePlanHeaders: [
          {
            scheduledDate: 'fecha-inválida',
            labelDate: '2026-07-14T00:00:00',
            carePlanBody: [{ entryGuid: 'care-date', title: 'Control de signos vitales' }],
          },
        ],
      });
      expect(panel.careDays[0]).toMatchObject({ day: '2026-07-14', label: '14-07-2026' });
    });

    it('translates and deduplicates technical care-plan labels', () => {
      const panel = parseClinicalPanel([], {
        medicationStates: [],
        carePlanHeaders: [
          {
            scheduledDate: '2026-07-14T00:00:00',
            carePlanBody: [
              {
                entryGuid: 'care-label',
                title: 'Cambio de posición',
                activity: 'assignedCareActivity',
                tag: 'assignedCareActivity',
              },
            ],
          },
        ],
      });
      expect(panel.careDays[0].actions[0]?.detail).toBe('Cuidado asignado');
    });

    it('keeps repeated Eloisa care GUIDs unique within the rendered plan', () => {
      const panel = parseClinicalPanel([], {
        medicationStates: [],
        carePlanHeaders: [
          {
            scheduledDate: '2026-07-15',
            carePlanBody: [
              { entryGuid: '00000000-0000-0000-0000-000000000000', title: 'Cambio de posición' },
              { entryGuid: '00000000-0000-0000-0000-000000000000', title: 'Aseo en cama' },
            ],
          },
        ],
      });
      const ids = panel.careDays[0].actions.map(action => action.id);
      expect(new Set(ids).size).toBe(ids.length);
    });
  });
});
