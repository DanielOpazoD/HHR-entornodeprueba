import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import { selectEligibleEgresoRows } from '@/features/rayen-import/domain/egresoReportEligibility';
import { requiresReview } from '@/features/rayen-import/domain/reconcileCensus';
import { collectSafeClinicalEpisodeIds } from '@/features/rayen-import/hooks/rayenStructuralConvergence';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it } from 'vitest';

describe('egresoReportPassportDigits', () => {
  const base = rayenToPatientData(
    {
      encounterId: 'S',
      run: '11.111.111-1',
      firstGivenName: 'S',
      firstFamilyName: 'P',
      birthDate: '1980-01-01',
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'H5',
      bed: 'C1',
      admissionDatetime: '2026-07-01T10:00:00-06:00',
    },
    new Date('2026-07-08T20:00:00Z')
  ).patient;
  const person = (rut: string, name: string, ep?: string, bedId = 'H5C1'): PatientData => ({
    ...base,
    bedId,
    rut,
    patientName: name,
    clinicalEpisodeId: ep,
    admissionDate: '2026-07-01',
    admissionTime: '10:00',
  });
  const rec = (beds: Record<string, PatientData>, extra: Partial<DailyRecord> = {}): DailyRecord =>
    ({
      date: '2026-07-08',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      activeExtraBeds: [],
      ...extra,
    }) as DailyRecord;
  const row = (run: string, ep?: string): EgresoReportRow => ({
    run,
    ...(ep ? { encounterId: ep } : {}),
    patientName: 'REPORTE',
    bedLabel: 'H5C1',
    fechaEgreso: '08-07-2026 12:00',
    servicio: '',
    edad: '',
    destino: 'Domicilio',
    motivo: 'Alta',
  });
  const otherPersonsDischarge = {
    id: 'other',
    bedId: 'H5C4',
    bedName: 'H5C4',
    bedType: 'Adulto',
    patientName: 'OTRA PERSONA',
    rut: '12.345.678-5',
    diagnosis: '',
    time: '09:00',
    status: 'Vivo' as const,
  };
  const motherWithCrib = (crib: PatientData): DailyRecord['beds'] => ({
    H5C1: { ...person('11.111.111-1', 'MADRE', '9001'), clinicalCrib: crib },
  });

  it.each(['P123456785', 'p-123 456785'])(
    'a newborn with passport leaves the crib with its egreso although another RUT with its digits was discharged (%s)',
    reported => {
      const record = rec(motherWithCrib(person('P123456785', 'RN')), {
        discharges: [otherPersonsDischarge],
      } as Partial<DailyRecord>);
      for (const sync of [0, 1]) {
        const result = applyEgresoReport(
          createEmptyCensusImportDiff(true),
          [row(reported)],
          record
        );
        // Before, the crib was emptied and the other person's discharge stood in for this egreso.
        expect(result.updates, `sync ${sync}`).toMatchObject([
          { bedId: 'H5C1', changes: [{ field: 'clinicalCrib', to: undefined }] },
        ]);
        expect(result.reportEgresos, `sync ${sync}`).toMatchObject([
          { run: 'P123456785', fromClinicalCrib: true },
        ]);
        expect(result.conflicts).toEqual([]);
      }
    }
  );

  it('the RUT patient discharged earlier still explains its own repeated row', () => {
    const record = rec({}, { discharges: [otherPersonsDischarge] } as Partial<DailyRecord>);
    const result = applyEgresoReport(createEmptyCensusImportDiff(true), [row('123456785')], record);
    expect(result.reportEgresos ?? []).toEqual([]);
    expect(result.conflicts).toEqual([]);
  });

  it("a passport row with its own episode does not take the episode of the RUT patient's bed", () => {
    const record = rec({
      ...motherWithCrib(person('P123456785', 'RN')),
      H5C2: person('12.345.678-5', 'OTRA PERSONA', '2002', 'H5C2'),
    });
    const result = applyEgresoReport(
      createEmptyCensusImportDiff(true),
      [row('P123456785', '1001')],
      record
    );
    // Before, 2002 counted as the newborn's active episode and the egreso was filed as an old
    // stay while the crib stayed occupied, without review. Now the crib's unconfirmed episode is
    // reviewed, as for any document.
    expect(result.reportEgresos ?? []).toEqual([]);
    expect(result.discharges).toEqual([]);
    expect(result.conflicts).toMatchObject([{ bedId: 'H5C1', rut: 'P123456785' }]);
  });

  it('two people whose documents share digits each leave their own bed', () => {
    const record = rec({
      H5C1: person('P123456785', 'PASAPORTE'),
      H5C2: person('12.345.678-5', 'RUT', undefined, 'H5C2'),
    });
    const rows = [row('P123456785'), { ...row('12.345.678-5'), bedLabel: 'H5C2' }];
    const once = applyEgresoReport(createEmptyCensusImportDiff(true), rows, record);
    for (const result of [once, applyEgresoReport(once, rows, record)]) {
      expect(result.discharges.map(entry => [entry.bedId, entry.rut])).toEqual([
        ['H5C1', 'P123456785'],
        ['H5C2', '12.345.678-5'],
      ]);
      expect(result.conflicts).toEqual([]);
    }
  });
});

describe('egresoReportPavilionRecovery', () => {
  const makeRecord = (): DailyRecord => ({
    date: '2026-07-14',
    beds: {},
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

  const reportRow = (bedLabel: string): EgresoReportRow => ({
    run: '10.000.128-4',
    patientName: 'Paciente recuperación',
    bedLabel,
    servicio: 'Recuperación Pabellón',
    edad: '',
    destino: 'Domicilio',
    motivo: '',
    fechaEgreso: '14-07-2026 12:00',
  });

  const patient = (bedId: string): PatientData => ({
    ...EMPTY_PATIENT,
    bedId,
    patientName: 'Paciente existente',
    rut: '10.000.145-4',
  });

  describe('administrative egreso pavilion recovery policy', () => {
    it.each(['P-R1', 'Pabellón-R2'])(
      'omits administrative movements from pavilion recovery position %s',
      bedLabel => {
        const enriched = applyEgresoReport(makeDiff(), [reportRow(bedLabel)], makeRecord());

        expect(enriched.discharges).toEqual([]);
        expect(enriched.reportEgresos ?? []).toEqual([]);
        expect(enriched.conflicts).toEqual([]);
        expect(requiresReview(enriched)).toBe(false);
      }
    );

    it.each(['P-R1', 'Pabellón-R2'])(
      'preserves an existing diff when pavilion recovery position %s is the only report row',
      bedLabel => {
        const admissionPatient = patient('H1C1');
        const updatedPatient = patient('R4');
        const existingDiff = makeDiff({
          admissions: [
            { bedId: 'H1C1', patient: admissionPatient, isCma: false, source: {} as never },
          ],
          updates: [
            {
              bedId: 'R4',
              rut: updatedPatient.rut,
              patientName: updatedPatient.patientName,
              changes: [],
              patient: updatedPatient,
              source: {} as never,
            },
          ],
          conflicts: [
            {
              bedId: 'H2C1',
              patientName: 'Paciente en revisión',
              reason: 'Conflicto existente',
            },
          ],
        });

        const enriched = applyEgresoReport(existingDiff, [reportRow(bedLabel)], makeRecord());

        expect(enriched.admissions).toEqual(existingDiff.admissions);
        expect(enriched.updates).toEqual(existingDiff.updates);
        expect(enriched.conflicts).toEqual(existingDiff.conflicts);
        expect(enriched.discharges).toEqual([]);
        expect(enriched.reportEgresos ?? []).toEqual([]);
        expect(requiresReview(enriched)).toBe(true);
      }
    );
  });
});

describe('egresoReportResolvedCollision', () => {
  const base = rayenToPatientData(
    {
      encounterId: 'S',
      run: '11.111.111-1',
      firstGivenName: 'S',
      firstFamilyName: 'P',
      birthDate: '1980-01-01',
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'H5',
      bed: 'C1',
      admissionDatetime: '2026-07-01T10:00:00-06:00',
    },
    new Date('2026-07-08T20:00:00Z')
  ).patient;
  const person = (rut: string, name: string, ep?: string, bedId = 'H5C1'): PatientData => ({
    ...base,
    bedId,
    rut,
    patientName: name,
    clinicalEpisodeId: ep,
    admissionDate: '2026-07-01',
    admissionTime: '10:00',
  });
  const rec = (beds: Record<string, PatientData>, extra: Partial<DailyRecord> = {}): DailyRecord =>
    ({
      date: '2026-07-08',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
      activeExtraBeds: [],
      ...extra,
    }) as DailyRecord;
  const row = (
    run: string,
    ep?: string,
    bedLabel = 'H5C1',
    fecha = '08-07-2026 12:00'
  ): EgresoReportRow => ({
    run,
    ...(ep ? { encounterId: ep } : {}),
    patientName: 'REPORTE',
    bedLabel,
    fechaEgreso: fecha,
    servicio: '',
    edad: '',
    destino: 'Domicilio',
    motivo: 'Alta',
  });
  const mv = (rut: string, bedId: string, extra = {}) => ({
    id: `m-${rut}`,
    bedId,
    bedName: bedId,
    bedType: 'Adulto',
    patientName: 'HIST',
    rut,
    diagnosis: '',
    time: '09:00',
    status: 'Vivo' as const,
    ...extra,
  });
  const cases: Record<string, [EgresoReportRow[], DailyRecord]> = {
    // passport with exact episode; unrelated RUT patient with same digits in another bed
    exactEpisodeBlocked: [
      [row('P123456785', '1001')],
      rec({
        H5C1: person('P123456785', 'PASAPORTE', '1001'),
        H5C2: person('12.345.678-5', 'RUT', '2002', 'H5C2'),
      }),
    ],
    exactEpisodeAlone: [
      [row('P123456785', '1001')],
      rec({ H5C1: person('P123456785', 'PASAPORTE', '1001') }),
    ],
    // legacy (e) before and after staff discharge; bed reused by a new patient
    legacyInBed: [
      [row('1234567A')],
      rec({
        H5C1: person('123.456-7', 'LEGADO', '1001'),
        H5C2: person('11.111.111-1', 'OTRO', '3003', 'H5C2'),
      }),
    ],
    legacyAfterManualDischarge: [
      [row('1234567A')],
      rec({ H5C1: person('11.111.111-1', 'NUEVO', '3003') }, {
        discharges: [mv('123.456-7', 'H5C1')],
      } as Partial<DailyRecord>),
    ],
    legacyAfterManualDischargeWithEp: [
      [row('1234567A', '1001')],
      rec({ H5C1: person('11.111.111-1', 'NUEVO', '3003') }, {
        discharges: [mv('123.456-7', 'H5C1', { clinicalEpisodeId: '1001' })],
      } as Partial<DailyRecord>),
    ],
    // deleted discharge of another person with same digits
    deletedHistory: [
      [row('P123456785')],
      rec({ H5C1: person('P123456785', 'PASAPORTE') }, {
        discharges: [mv('12.345.678-5', 'H5C2', { deletedAt: '2026-07-08T10:00:00Z' })],
      } as Partial<DailyRecord>),
    ],
    // old rows (other days) colliding
    oldRowCollides3d: [
      [row('P123456785', undefined, 'H5C1', '05-07-2026 12:00')],
      rec({ H5C1: person('12.345.678-5', 'RUT', '1001') }),
    ],
    oldRowNoCollision3d: [
      [row('P123456785', undefined, 'H5C1', '05-07-2026 12:00')],
      rec({ H5C1: person('11.111.111-1', 'OTRO', '1001') }),
    ],
    oldRowCollides20d: [
      [row('P123456785', undefined, 'H5C1', '18-06-2026 12:00')],
      rec({ H5C1: person('12.345.678-5', 'RUT', '1001') }),
    ],
    // K interior stored with dots vs row without
    kInterior: [[row('12K3456785')], rec({ H5C1: person('12K.345.678-5', 'K', '1001') })],
    // mixed case passport w/ spaces
    passportSpaces: [[row('p 123-456.785')], rec({ H5C1: person('P123456785', 'PASAPORTE') })],
    // the original cross, with/without episode
    crossNoEp: [
      [row('P123456785')],
      rec({
        H5C1: person('12.345.678-5', 'RUT'),
        H5C2: person('11.111.111-1', 'OTRO', '3003', 'H5C2'),
      }),
    ],
    crossEp: [
      [row('P123456785')],
      rec({
        H5C1: person('12.345.678-5', 'RUT', '1001'),
        H5C2: person('11.111.111-1', 'OTRO', '3003', 'H5C2'),
      }),
    ],
    // RN free-text document under maternal RUN; mother's own RUT row
    rnFreeText: [
      [row('12.345.678-5', undefined)],
      rec({
        H5C1: {
          ...person('12.345.678-5', 'MADRE', '1001'),
          clinicalCrib: person('RN 12.345.678-5', 'RN', 'RN1'),
        },
      }),
    ],
  };
  it.each([
    'legacyAfterManualDischarge',
    'legacyAfterManualDischargeWithEp',
    'deletedHistory',
    'oldRowCollides20d',
    'exactEpisodeBlocked',
    'rnFreeText',
  ])('preserves actionable outcomes: %s', name => {
    const [rows, record] = cases[name];
    for (let sync = 0; sync < 2; sync++) {
      const result = applyEgresoReport(createEmptyCensusImportDiff(true), rows, record);
      expect(result.conflicts).toEqual([]);
      expect(result.discharges).toHaveLength(
        ['deletedHistory', 'exactEpisodeBlocked', 'rnFreeText'].includes(name) ? 1 : 0
      );
      if (name.startsWith('legacyAfter'))
        expect(collectSafeClinicalEpisodeIds(record, result.conflicts)).toEqual(['3003']);
    }
  });

  // Two captures must preserve the silent result and the unaffected clinical stage.
  it.each([
    ['P123456785', '12.345.678-5', '07-07-2026 23:30'],
    ['12.345.678-5', 'P123456785', '07-07-2026 12:00'],
    ['12.345.678-5', 'P123456785', '18-06-2026 12:00'],
    ['123.456-7', '1234567A', '07-07-2026 12:00'],
    ['12.345.678-5', 'P123456785', '09-07-2026 12:00'],
  ])('silently excludes ineligible %s / %s at %s', (stored, incoming, date) => {
    const record = rec({ H5C1: person(stored, 'OCUPANTE', '1001') });
    const report = {
      ...row(incoming, undefined, 'H5C1', date),
      ...(date.startsWith('09') ? {} : { exactEpisodeVerification: 'unverified' as const }),
    };
    let diff = createEmptyCensusImportDiff(true);
    for (let sync = 0; sync < 2; sync++) {
      diff = applyEgresoReport(diff, [report], record);
      expect(diff.conflicts).toEqual([]);
      expect(diff.discharges).toEqual([]);
      expect(diff.reportEgresos ?? []).toEqual([]);
      expect(collectSafeClinicalEpisodeIds(record, diff.conflicts)).toEqual(['1001']);
    }
  });
  it('preserves only the existing conflict when the passport discharge is already recorded', () => {
    const record = rec({}, { discharges: [mv('P123456785', 'H5C1')] } as Partial<DailyRecord>);
    let diff = createEmptyCensusImportDiff(true);
    diff.conflicts.push({ bedId: 'H5C2', rut: '12.345.678-5', reason: 'Existing review' });
    const existing = [...diff.conflicts];
    for (let sync = 0; sync < 2; sync++) {
      diff = applyEgresoReport(diff, [row('P123456785')], record);
      expect(diff.conflicts).toEqual(existing);
      expect(diff.discharges).toEqual([]);
      expect(diff.reportEgresos ?? []).toEqual([]);
    }
  });
  it('records the reported episode statistically without discharging a different occupant', () => {
    const record = rec({ H5C1: person('12.345.678-5', 'OCUPANTE', '1001') });
    const result = applyEgresoReport(
      createEmptyCensusImportDiff(true),
      [row('P123456785', '777')],
      record
    );
    expect(result.discharges).toEqual([]);
    expect(result.reportEgresos).toMatchObject([{ run: 'P123456785', encounterId: '777' }]);
    expect(result.conflicts).toEqual([]);
  });

  it('does not review a digit-colliding duplicate discarded in favor of the exact episode', () => {
    const record = rec({
      H5C1: {
        ...person('123.456-7', 'MADRE', '1001'),
        clinicalCrib: person('123.456-7', 'RN', 'RN1'),
      },
    });
    const result = applyEgresoReport(
      createEmptyCensusImportDiff(true),
      [row('1234567A', '1001'), row('1234567A')],
      record
    );
    expect(result.discharges).toMatchObject([{ encounterId: '1001' }]);
    expect(result.conflicts).toEqual([]);
  });
});

describe('egresoReportSameDayReadmission', () => {
  const emptyDiff = (): CensusImportDiff => ({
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
  });

  describe('reingreso el mismo día', () => {
    const readmission = (
      discharges: unknown[],
      options: {
        date?: string;
        transfers?: unknown[];
        cma?: unknown[];
        admissionDate?: string;
        admissionTime?: string;
      } = {}
    ) =>
      asStoredDailyRecordShape({
        date: options.date ?? '2026-11-01',
        beds: {
          R2: {
            ...EMPTY_PATIENT,
            bedId: 'R2',
            patientName: 'Paciente Sintético',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'synthetic-new',
            admissionDate: options.admissionDate ?? options.date ?? '2026-11-01',
            admissionTime: options.admissionTime ?? '20:24',
          },
        },
        discharges,
        transfers: options.transfers ?? [],
        cma: options.cma ?? [],
      });
    const row = (fechaEgreso: string, over: Record<string, unknown> = {}) =>
      ({
        encounterId: '',
        run: '11.111.111-1',
        patientName: 'Paciente Sintético',
        bedLabel: 'R2',
        fechaEgreso,
        destino: 'Domicilio',
        motivo: 'Alta hospitalaria',
        exactEpisodeVerification: 'unverified',
        ...over,
      }) as never;
    const applied = {
      rut: '11.111.111-1',
      clinicalEpisodeId: 'synthetic-old',
      time: '11:55',
      movementDate: '2026-11-01',
      bedId: 'R2',
    };

    it('no reabre un alta ya aplicada anterior al episodio activo', () => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [row('01-11-2026 11:55')],
        readmission([applied])
      );
      expect(result.rows).toEqual([]);
      expect(result.diff.conflicts).toEqual([]);
    });

    it.each([
      ['hora local coincidente (>= 2026-09-23)', '2026-11-01', '01-11-2026 16:13', '16:13'],
      [
        'hora continental convertida a Rapa Nui (< 2026-09-23)',
        '2026-09-10',
        '10-09-2026 16:13',
        '14:13',
      ],
    ])(
      'no reabre un traslado ya aplicado anterior al reingreso del mismo día (%s)',
      (_label, censusDay, fechaEgreso, transferTime) => {
        const result = selectEligibleEgresoRows(
          emptyDiff(),
          [row(fechaEgreso, { destino: 'Otro establecimiento', motivo: 'Traslado' })],
          readmission([], {
            date: censusDay,
            admissionDate: censusDay,
            transfers: [
              {
                ...applied,
                movementDate: censusDay,
                time: transferTime,
                evacuationMethod: 'Avión comercial',
                receivingCenter: 'Hospital del Salvador',
              },
            ],
          })
        );
        expect(result.rows).toEqual([]);
        expect(result.diff.conflicts).toEqual([]);
      }
    );

    it('no reabre una salida CMA ya aplicada anterior al reingreso del mismo día', () => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [row('01-11-2026 14:15')],
        readmission([], {
          cma: [
            {
              id: 'cma-old',
              rut: '11.111.111-1',
              patientName: 'Paciente Sintético',
              clinicalEpisodeId: 'synthetic-old',
              originalBedId: 'R2',
              dischargeTime: '14:15',
            },
          ],
        })
      );
      expect(result.rows).toEqual([]);
      expect(result.diff.conflicts).toEqual([]);
    });

    it('reconoce traslado nocturno con cruce de medianoche continental previo al reingreso de madrugada', () => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [row('11-09-2026 00:30', { destino: 'Otro establecimiento', motivo: 'Traslado' })],
        readmission([], {
          date: '2026-09-10',
          admissionDate: '2026-09-11',
          admissionTime: '01:15',
          transfers: [
            {
              ...applied,
              movementDate: '2026-09-10',
              time: '22:30',
            },
          ],
        })
      );
      expect(result.rows).toEqual([]);
      expect(result.diff.conflicts).toEqual([]);
    });

    it('preserva la etiqueta unverified-report-row del segundo egreso cuando el primero ya fue aplicado', () => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [
          row('01-11-2026 16:13', { destino: 'Otro establecimiento', motivo: 'Traslado' }),
          row('01-11-2026 23:30'),
        ],
        readmission([], {
          transfers: [{ ...applied, time: '16:13' }],
        })
      );
      expect(result.rows).toEqual([]);
      expect(result.diff.conflicts).toHaveLength(1);
      expect(result.diff.conflicts[0]).toMatchObject({
        bedId: 'R2',
        code: 'unverified-report-row',
      });
    });

    it.each([
      ['traslado posterior al ingreso activo', '01-11-2026 21:30', [{ ...applied, time: '21:30' }]],
      [
        'traslado del episodio activo',
        '01-11-2026 16:13',
        [{ ...applied, time: '16:13', clinicalEpisodeId: 'synthetic-new' }],
      ],
      [
        'traslado registrado en otra cama',
        '01-11-2026 16:13',
        [{ ...applied, time: '16:13', bedId: 'R1' }],
      ],
      [
        'traslado anulado (tombstone)',
        '01-11-2026 16:13',
        [{ ...applied, time: '16:13', deletedAt: '2026-11-01T17:00:00.000Z' }],
      ],
      [
        'traslado anidado de cuna no suprime la cama principal',
        '01-11-2026 16:13',
        [{ ...applied, time: '16:13', isNested: true }],
      ],
    ])('pide revisión en traslado si %s', (_case, fechaEgreso, transfers) => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [row(fechaEgreso, { destino: 'Otro establecimiento', motivo: 'Traslado' })],
        readmission([], { transfers })
      );
      expect(result.rows.length + result.diff.conflicts.length).toBe(1);
    });

    it.each([
      ['el alta no se aplicó', '01-11-2026 11:55', []],
      ['el alta es posterior al ingreso activo', '01-11-2026 23:00', [applied]],
      [
        'el alta registrada es del episodio activo',
        '01-11-2026 11:55',
        [{ ...applied, clinicalEpisodeId: 'synthetic-new' }],
      ],
      [
        'el alta registrada no tiene episodio',
        '01-11-2026 11:55',
        [{ ...applied, clinicalEpisodeId: '' }],
      ],
      ['la fila no coincide con el alta registrada', '01-11-2026 16:00', [applied]],
      ['el alta registrada es de otra cama', '01-11-2026 11:55', [{ ...applied, bedId: 'R1' }]],
      [
        'el alta registrada no tiene día',
        '01-11-2026 11:55',
        [{ ...applied, movementDate: undefined }],
      ],
      ['la hora registrada está malformada', '01-11-2026 9:55', [{ ...applied, time: '9:55' }]],
      ['la fila es de otro día', '31-10-2026 11:55', [applied]],
      [
        'el alta registrada es posterior al ingreso',
        '01-11-2026 21:30',
        [{ ...applied, time: '21:30' }],
      ],
    ])('pide revisión si %s', (_case, fechaEgreso, discharges) => {
      const result = selectEligibleEgresoRows(
        emptyDiff(),
        [row(fechaEgreso)],
        readmission(discharges)
      );
      // Nunca se descarta en silencio: se vincula a la cama o queda como revisión.
      expect(result.rows.length + result.diff.conflicts.length).toBe(1);
    });
  });
});
