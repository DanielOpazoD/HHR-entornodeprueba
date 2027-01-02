import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import { selectEligibleEgresoRows } from '@/features/rayen-import/domain/egresoReportEligibility';
import { requiresReview } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { collectSafeClinicalEpisodeIds } from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

const basePatient = rayenToPatientData(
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
  ...basePatient,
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

const reportRow = (
  run: string,
  ep?: string,
  bedLabel = 'H5C1',
  fecha = '08-07-2026 12:00',
  extra: Partial<EgresoReportRow> = {}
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
  ...extra,
});

describe('egresoReportDocumentSelection', () => {
  describe('episode-less report document selection', () => {
    it.each(['10:00', '22:00'])('discharges each own occupant when the RUT row is at %s', time => {
      const r = rec({
        H5C1: person('12.345.678-5', 'RUT', '1001'),
        H5C2: person('P123456785', 'PAS', '4004', 'H5C2'),
      });
      const rows = [
        reportRow('12.345.678-5', undefined, 'H5C1', `07-07-2026 ${time}`),
        reportRow(
          'P123456785',
          undefined,
          'H5C2',
          `07-07-2026 ${time === '10:00' ? '22:00' : '10:00'}`
        ),
      ];
      const once = applyEgresoReport(createEmptyCensusImportDiff(true), rows, r);
      for (const result of [once, applyEgresoReport(once, rows, r)]) {
        expect(result.discharges).toEqual([
          expect.objectContaining({ bedId: 'H5C1', encounterId: '1001', rut: '12.345.678-5' }),
          expect.objectContaining({ bedId: 'H5C2', encounterId: '4004', rut: 'P123456785' }),
        ]);
        expect(result.conflicts).toEqual([]);
      }
    });

    it.each(['10:00', '22:00'])(
      'discharges each own occupant when the passport row is at %s',
      time => {
        const r = rec({
          H5C2: person('P123456785', 'PAS', '4004', 'H5C2'),
          H5C1: person('12.345.678-5', 'RUT', '1001'),
        });
        const rows = [
          reportRow('P123456785', undefined, 'H5C2', `07-07-2026 ${time}`),
          reportRow(
            '12.345.678-5',
            undefined,
            'H5C1',
            `07-07-2026 ${time === '10:00' ? '22:00' : '10:00'}`
          ),
        ];
        const once = applyEgresoReport(createEmptyCensusImportDiff(true), rows, r);
        for (const result of [once, applyEgresoReport(once, rows, r)]) {
          expect(result.discharges).toEqual([
            expect.objectContaining({ bedId: 'H5C2', encounterId: '4004', rut: 'P123456785' }),
            expect.objectContaining({ bedId: 'H5C1', encounterId: '1001', rut: '12.345.678-5' }),
          ]);
          expect(result.conflicts).toEqual([]);
        }
      }
    );

    it.each([
      ['12.345.678-5', '123456785'],
      ['P123456785', 'p-123 456785'],
    ])('keeps the latest row for the same document %s', (document, formatted) => {
      const r = rec({ H5C1: person(document, 'SINTETICO', '1001') });
      const early = reportRow(document, undefined, 'H5C1', '07-07-2026 10:00');
      const late = reportRow(formatted, undefined, 'H5C1', '07-07-2026 22:00');
      const expected = applyEgresoReport(createEmptyCensusImportDiff(true), [late], r);
      expect(expected.discharges).toHaveLength(1);
      for (const rows of [
        [early, late],
        [late, early],
      ]) {
        const once = applyEgresoReport(createEmptyCensusImportDiff(true), rows, r);
        expect(once).toEqual(expected);
        expect(applyEgresoReport(once, rows, r).discharges).toEqual(expected.discharges);
      }
    });

    it('discharges the passport occupant despite a routine RUT diagnosis update', () => {
      const r = rec({
        H5C2: person('P123456785', 'PAS', '4004', 'H5C2'),
        H5C1: person('12.345.678-5', 'RUT', '1001'),
      });
      const diff = createEmptyCensusImportDiff(true);
      diff.updates.push({
        bedId: 'H5C1',
        rut: '12.345.678-5',
        patientName: 'RUT',
        changes: [{ field: 'pathology', from: 'a', to: 'b' }],
        patient: r.beds.H5C1,
      });
      const result = applyEgresoReport(diff, [reportRow('P123456785', undefined, 'H5C2')], r);
      expect(result.discharges).toEqual([
        expect.objectContaining({ bedId: 'H5C2', encounterId: '4004' }),
      ]);
      expect(result.conflicts).toEqual([]);
      expect(result.updates).toEqual(diff.updates);
    });
  });
});

describe('egresoReportExactEpisodeBoundary', () => {
  const occ = (bedId: string, rut: string, name: string, ep?: string) =>
    ({
      ...EMPTY_PATIENT,
      bedId,
      patientName: name,
      rut,
      clinicalEpisodeId: ep,
      admissionDate: '2026-08-30',
      admissionTime: '09:00',
    }) as DailyRecord['beds'][string];
  const makeBoundaryRecord = (beds: DailyRecord['beds']): DailyRecord =>
    ({
      date: '2026-09-02',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-02T10:00:00.000Z',
    }) as DailyRecord;
  const boundaryRow = (run: string, ep?: string): EgresoReportRow => ({
    ...(ep ? { encounterId: ep, exactEpisodeVerification: 'verified' as const } : {}),
    run,
    patientName: 'Reporte',
    bedLabel: 'H4C1',
    servicio: 'Medicina',
    edad: '60',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '02-09-2026 10:00',
  });
  const run = (record: DailyRecord, rows: EgresoReportRow[]) =>
    replanRayenStructure(
      record,
      {
        sourceSnapshot: {
          capturedAt: '2026-09-02T12:00:00-06:00',
          facilityId: 1342,
          encounters: [],
          isComplete: true,
        },
        egresoRows: rows,
        reportDate: '2026-09-02',
        isHistoricalDay: false,
        invalidEpisodeIds: new Set<string>(),
      },
      {
        dailyRecord: {
          getForDate: vi.fn().mockResolvedValue(null),
          getAuthoritativeForDate: vi.fn().mockResolvedValue(null),
        } as unknown as DailyRecordRepositoryPort,
        isAdmin: false,
        fetchPatientFlowReport: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
        fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: '', error: 'unavailable' }),
        lookupEgresos: vi.fn().mockResolvedValue([]),
      }
    );

  it(
    'discharges the exact episode despite a legacy document or another digit collision',
    { timeout: 120000 },
    async () => {
      const cases: Record<string, [DailyRecord, EgresoReportRow[]]> = {
        crossNoEp: [
          makeBoundaryRecord({ H4C1: occ('H4C1', '12.345.678-5', 'Rut') }),
          [boundaryRow('P123456785')],
        ],
        crossEp: [
          makeBoundaryRecord({ H4C1: occ('H4C1', '12.345.678-5', 'Rut', '777') }),
          [boundaryRow('P123456785')],
        ],
        legacyEp: [
          makeBoundaryRecord({ H4C1: occ('H4C1', '123.456-7', 'Legado', '777') }),
          [boundaryRow('1234567A', '777')],
        ],
        passportEpWithOtherRut: [
          makeBoundaryRecord({
            H4C1: occ('H4C1', 'P123456785', 'Pasaporte', '777'),
            H4C2: occ('H4C2', '12.345.678-5', 'Rut', '888'),
          }),
          [boundaryRow('P123456785', '777')],
        ],
      };
      for (const [name, [record, rows]] of Object.entries(cases)) {
        const result = await run(record, rows);
        if (name.startsWith('cross')) {
          expect(result.discharges, name).toEqual([]);
          expect(result.conflicts, name).toEqual([]);
        } else {
          expect(result.discharges, name).toMatchObject([{ bedId: 'H4C1', encounterId: '777' }]);
          expect(result.conflicts, name).toEqual([]);
        }
      }
    }
  );
});

describe('egresoReportPassportBoundary', () => {
  const syntheticBase = rayenToPatientData(
    {
      encounterId: 'SYNTHETIC',
      run: '11.111.111-1',
      firstGivenName: 'SINTETICO',
      firstFamilyName: 'PRUEBA',
      birthDate: '1980-01-01',
      service: 'Área Médico Quirúrgica Indiferenciada',
      room: 'H5',
      bed: 'C1',
      admissionDatetime: '2026-07-01T10:00:00-06:00',
    },
    new Date('2026-07-08T20:00:00Z')
  ).patient;
  const occupant = (rut: string, name = 'OCUPANTE SINTETICO'): PatientData => ({
    ...syntheticBase,
    rut,
    patientName: name,
    clinicalEpisodeId: undefined,
    admissionDate: '2026-07-01',
    admissionTime: '10:00',
  });
  const record = (rut: string): DailyRecord => rec({ H5C1: occupant(rut) });
  const passportRow = (
    run: string,
    fecha: string,
    verification?: EgresoReportRow['exactEpisodeVerification']
  ): EgresoReportRow => ({
    run,
    patientName: 'REPORTE SINTETICO',
    bedLabel: 'H5C1',
    fechaEgreso: fecha,
    ...(verification ? { exactEpisodeVerification: verification } : {}),
    servicio: '',
    edad: '',
    destino: 'Domicilio',
    motivo: 'Alta',
  });

  describe('passport report document boundary', () => {
    it.each([undefined, '1001'])(
      'does not discharge a RUT occupant and keeps the passport egreso (episode %s)',
      episode => {
        const r = record('12.345.678-5');
        r.beds.H5C1.clinicalEpisodeId = episode;
        const result = applyEgresoReport(
          createEmptyCensusImportDiff(true),
          [passportRow('P123456785', '08-07-2026 12:00')],
          r
        );
        expect(result.discharges).toEqual([]);
        expect(result.reportEgresos).toMatchObject([{ run: 'P123456785' }]);
        expect(result.conflicts).toEqual([]);
      }
    );

    it.each([
      ['12.345.678-5', '123456785'],
      ['P123456785', 'p-123 456785'],
    ])('preserves matching %s / %s', (stored, reported) => {
      const result = applyEgresoReport(
        createEmptyCensusImportDiff(true),
        [passportRow(reported, '08-07-2026 12:00')],
        record(stored)
      );
      expect(result.discharges).toHaveLength(1);
      expect(result.conflicts).toEqual([]);
    });
  });

  it.each([
    'principal',
    'crib',
    'admission',
    'admitted-crib',
    'move',
    'update',
    'pending',
    'active-crib',
    'conflict',
    'discharge',
  ] as const)('retains the RUT plans in %s and records only the passport egreso', location => {
    const r = record('99.999.999-9');
    const diff = createEmptyCensusImportDiff(true);
    const patient = occupant('12.345.678-5');
    const source = {
      encounterId: 'SYNTHETIC',
      run: patient.rut,
      firstGivenName: 'SINTETICO',
      firstFamilyName: 'PRUEBA',
      service: '',
      room: 'H5',
      bed: 'C1',
    };
    if (location === 'principal') r.beds.H5C1 = patient;
    if (location === 'crib') r.beds.H5C1.clinicalCrib = patient;
    if (location === 'admission') diff.admissions.push({ bedId: 'H5C2', patient, isCma: false });
    if (location === 'admitted-crib')
      diff.admissions.push({
        bedId: 'H5C2',
        patient: { ...occupant('99.999.999-9'), clinicalCrib: patient },
        isCma: false,
      });
    if (location === 'move')
      diff.moves.push({
        fromBedId: 'H5C1',
        toBedId: 'H5C2',
        rut: patient.rut,
        patientName: patient.patientName,
        source,
      });
    if (location === 'update')
      diff.updates.push({
        bedId: 'H5C1',
        rut: patient.rut,
        patientName: patient.patientName,
        patient,
        changes: [{ field: 'clinicalCrib', from: patient, to: undefined }],
      });
    if (location === 'pending')
      diff.pendingAdministrativeDischarges.push({
        bedId: 'H5C1',
        rut: patient.rut,
        patientName: patient.patientName,
        signal: 'clinical-closure',
        verification: {
          medicalEpicrisis: 'confirmed',
          nursingEpicrisis: 'unknown',
          hospitalDischarge: 'not-detected',
        },
      });
    if (location === 'active-crib')
      diff.activeClinicalCribs = [{ parentBedId: 'H5C1', patient, source }];
    if (location === 'conflict')
      diff.conflicts.push({ bedId: 'H5C1', rut: patient.rut, reason: 'SYNTHETIC' });
    if (location === 'discharge')
      diff.discharges.push({
        bedId: 'H5C2',
        rut: patient.rut,
        patientName: patient.patientName,
        kind: 'alta',
        status: 'Vivo',
        reason: 'administrative-discharge',
      });
    const result = applyEgresoReport(diff, [passportRow('P123456785', '08-07-2026 12:00')], r);
    expect(result.discharges).toEqual(diff.discharges);
    expect(result.reportEgresos).toMatchObject([{ run: 'P123456785' }]);
    expect(result.admissions).toEqual(diff.admissions);
    expect(result.moves).toEqual(diff.moves);
    expect(result.updates).toEqual(diff.updates);
    expect(result.pendingAdministrativeDischarges).toEqual(diff.pendingAdministrativeDischarges);
    expect(result.conflicts).toEqual(diff.conflicts);
  });

  it.each(['08-07-2026 12:00', '07-07-2026 12:00'])(
    'keeps legacy truncated documents visible (%s)',
    stamp => {
      const result = applyEgresoReport(
        createEmptyCensusImportDiff(true),
        [passportRow('1234567A', stamp)],
        record('123.456-7')
      );
      expect(result.discharges).toEqual([]);
      expect(result.reportEgresos ?? []).toEqual([]);
      expect(result.conflicts).toHaveLength(1);
    }
  );

  it('keeps the exact passport episode ahead of an episode-less duplicate', () => {
    const r = record('P123456785');
    r.beds.H5C1.clinicalEpisodeId = '1001';
    r.beds.H5C2 = { ...occupant('99.999.999-9'), bedId: 'H5C2' };
    const diff = createEmptyCensusImportDiff(true);
    diff.unchangedCount = 2;
    diff.summary.unchanged = 2;
    const result = applyEgresoReport(
      diff,
      [
        passportRow('p-123456785', '08-07-2026 12:00'),
        { ...passportRow('P123456785', '08-07-2026 12:00'), encounterId: '1001' },
      ],
      r
    );
    expect(result.discharges).toHaveLength(1);
    expect(result.discharges[0].encounterId).toBe('1001');
    expect(result.conflicts).toEqual([]);
    expect(result.unchangedCount).toBe(1);
    expect(result.summary.unchanged).toBe(1);
  });

  it.each(['discharges', 'transfers', 'cma'] as const)(
    'keeps the passport egreso despite a RUT with its digits recorded in %s',
    collection => {
      const r = record('99.999.999-9');
      const movement = {
        id: 'synthetic-movement',
        bedId: 'H5C2',
        bedName: 'H5C2',
        bedType: 'Adulto',
        patientName: 'HISTORIA SINTETICA',
        rut: '12.345.678-5',
        diagnosis: '',
        time: '12:00',
        status: 'Vivo' as const,
      };
      const withHistory = { ...r, [collection]: [movement] } as DailyRecord;
      const result = applyEgresoReport(
        createEmptyCensusImportDiff(true),
        [passportRow('P123456785', '08-07-2026 12:00')],
        withHistory
      );
      expect(result.discharges).toEqual([]);
      expect(result.reportEgresos).toMatchObject([{ run: 'P123456785' }]);
      expect(result.conflicts).toEqual([]);
    }
  );

  it('still discharges the same passport in an attached crib', () => {
    const r = record('99.999.999-9');
    r.beds.H5C1.clinicalCrib = occupant('P123456785');
    const result = applyEgresoReport(
      createEmptyCensusImportDiff(true),
      [passportRow('p-123 456785', '08-07-2026 12:00')],
      r
    );
    expect(result.discharges).toEqual([]);
    expect(result.reportEgresos).toHaveLength(1);
    expect(result.reportEgresos?.[0].fromClinicalCrib).toBe(true);
    expect(result.updates[0].changes).toMatchObject([{ field: 'clinicalCrib', to: undefined }]);
    expect(result.conflicts).toEqual([]);
  });

  it.each(['principal', 'crib'] as const)(
    'accepts a legacy document with an exact %s episode',
    location => {
      const r = record('99.999.999-9');
      const patient = { ...occupant('123.456-7'), clinicalEpisodeId: '777' };
      if (location === 'principal') r.beds.H5C1 = patient;
      else r.beds.H5C1.clinicalCrib = patient;
      const result = applyEgresoReport(
        createEmptyCensusImportDiff(true),
        [
          {
            ...passportRow('1234567A', '08-07-2026 12:00'),
            encounterId: '777',
            exactEpisodeVerification: 'verified',
          },
        ],
        r
      );
      expect(result.conflicts).toEqual([]);
      if (location === 'principal')
        expect(result.discharges).toMatchObject([{ encounterId: '777' }]);
      else {
        expect(result.reportEgresos).toMatchObject([
          { encounterId: '777', fromClinicalCrib: true },
        ]);
        expect(result.updates[0].changes).toMatchObject([{ field: 'clinicalCrib', to: undefined }]);
      }
    }
  );
});

describe('egresoReportPassportDigits', () => {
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

  it.each([false, true])(
    'keeps only the ambiguous planned identity under review, reversed=%s',
    reversed => {
      const record = rec({ H5C1: person('11.111.111-1', 'SALIDA', 'ACTIVE') });
      const plan = createEmptyCensusImportDiff(true);
      plan.admissions.push({
        bedId: 'H5C2',
        patient: person('12.345.678-5', 'INGRESO', 'NEW', 'H5C2'),
        isCma: false,
      });
      const rows = [reportRow('11.111.111-1'), reportRow('12A3456785', undefined, 'H5C2')];
      if (reversed) rows.reverse();
      const before = structuredClone({ record, plan, rows });
      const result = applyEgresoReport(plan, rows, record);
      expect(result.admissions).toEqual(plan.admissions);
      expect(result.discharges.map(d => d.bedId)).toEqual(['H5C1']);
      expect(result.conflicts.map(c => c.rut)).toEqual(['12A3456785']);
      expect({ record, plan, rows }).toStrictEqual(before);
    }
  );

  it.each(['P123456785', 'p-123 456785'])(
    'a newborn with passport leaves the crib with its egreso although another RUT with its digits was discharged (%s)',
    reported => {
      const record = rec(motherWithCrib(person('P123456785', 'RN')), {
        discharges: [otherPersonsDischarge],
      } as Partial<DailyRecord>);
      for (const sync of [0, 1]) {
        const result = applyEgresoReport(
          createEmptyCensusImportDiff(true),
          [reportRow(reported)],
          record
        );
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
    const result = applyEgresoReport(
      createEmptyCensusImportDiff(true),
      [reportRow('123456785')],
      record
    );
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
      [reportRow('P123456785', '1001')],
      record
    );
    expect(result.reportEgresos ?? []).toEqual([]);
    expect(result.discharges).toEqual([]);
    expect(result.conflicts).toMatchObject([{ bedId: 'H5C1', rut: 'P123456785' }]);
  });

  it('two people whose documents share digits each leave their own bed', () => {
    const record = rec({
      H5C1: person('P123456785', 'PASAPORTE'),
      H5C2: person('12.345.678-5', 'RUT', undefined, 'H5C2'),
    });
    const rows = [reportRow('P123456785'), { ...reportRow('12.345.678-5'), bedLabel: 'H5C2' }];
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
  const makeRecord = (): DailyRecord => rec({}, { date: '2026-07-14' });

  const makeDiff = (over: Partial<CensusImportDiff> = {}): CensusImportDiff => ({
    ...createEmptyCensusImportDiff(false),
    ...over,
  });

  const pavilionRow = (bedLabel: string): EgresoReportRow => ({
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
        const enriched = applyEgresoReport(makeDiff(), [pavilionRow(bedLabel)], makeRecord());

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

        const enriched = applyEgresoReport(existingDiff, [pavilionRow(bedLabel)], makeRecord());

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
    exactEpisodeBlocked: [
      [reportRow('P123456785', '1001')],
      rec({
        H5C1: person('P123456785', 'PASAPORTE', '1001'),
        H5C2: person('12.345.678-5', 'RUT', '2002', 'H5C2'),
      }),
    ],
    exactEpisodeAlone: [
      [reportRow('P123456785', '1001')],
      rec({ H5C1: person('P123456785', 'PASAPORTE', '1001') }),
    ],
    legacyInBed: [
      [reportRow('1234567A')],
      rec({
        H5C1: person('123.456-7', 'LEGADO', '1001'),
        H5C2: person('11.111.111-1', 'OTRO', '3003', 'H5C2'),
      }),
    ],
    legacyAfterManualDischarge: [
      [reportRow('1234567A')],
      rec({ H5C1: person('11.111.111-1', 'NUEVO', '3003') }, {
        discharges: [mv('123.456-7', 'H5C1')],
      } as Partial<DailyRecord>),
    ],
    legacyAfterManualDischargeWithEp: [
      [reportRow('1234567A', '1001')],
      rec({ H5C1: person('11.111.111-1', 'NUEVO', '3003') }, {
        discharges: [mv('123.456-7', 'H5C1', { clinicalEpisodeId: '1001' })],
      } as Partial<DailyRecord>),
    ],
    deletedHistory: [
      [reportRow('P123456785')],
      rec({ H5C1: person('P123456785', 'PASAPORTE') }, {
        discharges: [mv('12.345.678-5', 'H5C2', { deletedAt: '2026-07-08T10:00:00Z' })],
      } as Partial<DailyRecord>),
    ],
    oldRowCollides3d: [
      [reportRow('P123456785', undefined, 'H5C1', '05-07-2026 12:00')],
      rec({ H5C1: person('12.345.678-5', 'RUT', '1001') }),
    ],
    oldRowNoCollision3d: [
      [reportRow('P123456785', undefined, 'H5C1', '05-07-2026 12:00')],
      rec({ H5C1: person('11.111.111-1', 'OTRO', '1001') }),
    ],
    oldRowCollides20d: [
      [reportRow('P123456785', undefined, 'H5C1', '18-06-2026 12:00')],
      rec({ H5C1: person('12.345.678-5', 'RUT', '1001') }),
    ],
    kInterior: [[reportRow('12K3456785')], rec({ H5C1: person('12K.345.678-5', 'K', '1001') })],
    passportSpaces: [
      [reportRow('p 123-456.785')],
      rec({ H5C1: person('P123456785', 'PASAPORTE') }),
    ],
    crossNoEp: [
      [reportRow('P123456785')],
      rec({
        H5C1: person('12.345.678-5', 'RUT'),
        H5C2: person('11.111.111-1', 'OTRO', '3003', 'H5C2'),
      }),
    ],
    crossEp: [
      [reportRow('P123456785')],
      rec({
        H5C1: person('12.345.678-5', 'RUT', '1001'),
        H5C2: person('11.111.111-1', 'OTRO', '3003', 'H5C2'),
      }),
    ],
    rnFreeText: [
      [reportRow('12.345.678-5', undefined)],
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

  it.each([
    ['P123456785', '12.345.678-5', '07-07-2026 23:30'],
    ['12.345.678-5', 'P123456785', '07-07-2026 12:00'],
    ['12.345.678-5', 'P123456785', '18-06-2026 12:00'],
    ['123.456-7', '1234567A', '07-07-2026 12:00'],
    ['12.345.678-5', 'P123456785', '09-07-2026 12:00'],
  ])('silently excludes ineligible %s / %s at %s', (stored, incoming, date) => {
    const record = rec({ H5C1: person(stored, 'OCUPANTE', '1001') });
    const report = {
      ...reportRow(incoming, undefined, 'H5C1', date),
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
      diff = applyEgresoReport(diff, [reportRow('P123456785')], record);
      expect(diff.conflicts).toEqual(existing);
      expect(diff.discharges).toEqual([]);
      expect(diff.reportEgresos ?? []).toEqual([]);
    }
  });

  it('records the reported episode statistically without discharging a different occupant', () => {
    const record = rec({ H5C1: person('12.345.678-5', 'OCUPANTE', '1001') });
    const result = applyEgresoReport(
      createEmptyCensusImportDiff(true),
      [reportRow('P123456785', '777')],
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
      [reportRow('1234567A', '1001'), reportRow('1234567A')],
      record
    );
    expect(result.discharges).toMatchObject([{ encounterId: '1001' }]);
    expect(result.conflicts).toEqual([]);
  });
});

describe('egresoReportSameDayReadmission', () => {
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
    const readmissionRow = (fechaEgreso: string, over: Record<string, unknown> = {}) =>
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

    it.each([true, false])(
      'un alta anterior confirmada se registra solo una vez, sin egresar el reingreso (lectura completa %s)',
      complete => {
        const report = readmissionRow('01-11-2026 11:55', {
          encounterId: applied.clinicalEpisodeId,
          exactEpisodeVerification: 'verified',
        });
        for (const recorded of [false, true]) {
          const result = applyEgresoReport(
            createEmptyCensusImportDiff(complete),
            [report, report],
            readmission(recorded ? [applied] : [])
          );
          expect(result.discharges).toEqual([]);
          expect(result.conflicts).toEqual([]);
          expect(result.reportEgresos?.map(entry => entry.encounterId) ?? []).toEqual(
            recorded ? [] : [applied.clinicalEpisodeId]
          );
        }
      }
    );

    it('no reabre un alta ya aplicada anterior al episodio activo', () => {
      const result = selectEligibleEgresoRows(
        createEmptyCensusImportDiff(false),
        [readmissionRow('01-11-2026 11:55')],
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
          createEmptyCensusImportDiff(false),
          [readmissionRow(fechaEgreso, { destino: 'Otro establecimiento', motivo: 'Traslado' })],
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
        createEmptyCensusImportDiff(false),
        [readmissionRow('01-11-2026 14:15')],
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
        createEmptyCensusImportDiff(false),
        [
          readmissionRow('11-09-2026 00:30', {
            destino: 'Otro establecimiento',
            motivo: 'Traslado',
          }),
        ],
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
        createEmptyCensusImportDiff(false),
        [
          readmissionRow('01-11-2026 16:13', {
            destino: 'Otro establecimiento',
            motivo: 'Traslado',
          }),
          readmissionRow('01-11-2026 23:30'),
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
        createEmptyCensusImportDiff(false),
        [readmissionRow(fechaEgreso, { destino: 'Otro establecimiento', motivo: 'Traslado' })],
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
        createEmptyCensusImportDiff(false),
        [readmissionRow(fechaEgreso)],
        readmission(discharges)
      );
      expect(result.rows.length + result.diff.conflicts.length).toBe(1);
    });
  });
});
