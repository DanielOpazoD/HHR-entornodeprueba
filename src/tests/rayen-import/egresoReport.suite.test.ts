import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('egresoReportDocumentSelection', () => {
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

  describe('episode-less report document selection', () => {
    it.each(['10:00', '22:00'])('discharges each own occupant when the RUT row is at %s', time => {
      const r = rec({
        H5C1: person('12.345.678-5', 'RUT', '1001'),
        H5C2: person('P123456785', 'PAS', '4004', 'H5C2'),
      });
      const rows = [
        row('12.345.678-5', undefined, 'H5C1', `07-07-2026 ${time}`),
        row('P123456785', undefined, 'H5C2', `07-07-2026 ${time === '10:00' ? '22:00' : '10:00'}`),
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
          row('P123456785', undefined, 'H5C2', `07-07-2026 ${time}`),
          row(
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
      const early = row(document, undefined, 'H5C1', '07-07-2026 10:00');
      const late = row(formatted, undefined, 'H5C1', '07-07-2026 22:00');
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
      const result = applyEgresoReport(diff, [row('P123456785', undefined, 'H5C2')], r);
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
  const rec = (beds: DailyRecord['beds']): DailyRecord =>
    ({
      date: '2026-09-02',
      beds,
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: '2026-09-02T10:00:00.000Z',
    }) as DailyRecord;
  const row = (run: string, ep?: string): EgresoReportRow => ({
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
        crossNoEp: [rec({ H4C1: occ('H4C1', '12.345.678-5', 'Rut') }), [row('P123456785')]],
        crossEp: [rec({ H4C1: occ('H4C1', '12.345.678-5', 'Rut', '777') }), [row('P123456785')]],
        legacyEp: [
          rec({ H4C1: occ('H4C1', '123.456-7', 'Legado', '777') }),
          [row('1234567A', '777')],
        ],
        passportEpWithOtherRut: [
          rec({
            H4C1: occ('H4C1', 'P123456785', 'Pasaporte', '777'),
            H4C2: occ('H4C2', '12.345.678-5', 'Rut', '888'),
          }),
          [row('P123456785', '777')],
        ],
      };
      for (const [name, [record, rows]] of Object.entries(cases)) {
        const result = await run(record, rows);
        if (name.startsWith('cross')) {
          // The passport row is another person's egreso: the RUT occupant stays, without review.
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
  const base = rayenToPatientData(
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
    ...base,
    rut,
    patientName: name,
    clinicalEpisodeId: undefined,
    admissionDate: '2026-07-01',
    admissionTime: '10:00',
  });
  const record = (rut: string): DailyRecord => ({
    date: '2026-07-08',
    beds: { H5C1: occupant(rut) },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });
  const row = (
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
        const rec = record('12.345.678-5');
        rec.beds.H5C1.clinicalEpisodeId = episode;
        const result = applyEgresoReport(
          createEmptyCensusImportDiff(true),
          [row('P123456785', '08-07-2026 12:00')],
          rec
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
        [row(reported, '08-07-2026 12:00')],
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
    const rec = record('99.999.999-9');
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
    if (location === 'principal') rec.beds.H5C1 = patient;
    if (location === 'crib') rec.beds.H5C1.clinicalCrib = patient;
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
    const result = applyEgresoReport(diff, [row('P123456785', '08-07-2026 12:00')], rec);
    expect(result.discharges).toEqual(diff.discharges);
    expect(result.reportEgresos).toMatchObject([{ run: 'P123456785' }]);
    expect(result.admissions).toEqual(diff.admissions);
    expect(result.moves).toEqual(diff.moves);
    expect(result.updates).toEqual(diff.updates);
    expect(result.pendingAdministrativeDischarges).toEqual(diff.pendingAdministrativeDischarges);
    // The RUT patient's own review stays: the passport row is not that person's egreso.
    expect(result.conflicts).toEqual(diff.conflicts);
  });
  it.each(['08-07-2026 12:00', '07-07-2026 12:00'])(
    'keeps legacy truncated documents visible (%s)',
    stamp => {
      const result = applyEgresoReport(
        createEmptyCensusImportDiff(true),
        [row('1234567A', stamp)],
        record('123.456-7')
      );
      expect(result.discharges).toEqual([]);
      expect(result.reportEgresos ?? []).toEqual([]);
      expect(result.conflicts).toHaveLength(1);
    }
  );

  it('keeps the exact passport episode ahead of an episode-less duplicate', () => {
    const rec = record('P123456785');
    rec.beds.H5C1.clinicalEpisodeId = '1001';
    rec.beds.H5C2 = { ...occupant('99.999.999-9'), bedId: 'H5C2' };
    const diff = createEmptyCensusImportDiff(true);
    diff.unchangedCount = 2;
    diff.summary.unchanged = 2;
    const result = applyEgresoReport(
      diff,
      [
        row('p-123456785', '08-07-2026 12:00'),
        { ...row('P123456785', '08-07-2026 12:00'), encounterId: '1001' },
      ],
      rec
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
      const rec = record('99.999.999-9');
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
      const withHistory = { ...rec, [collection]: [movement] } as DailyRecord;
      const result = applyEgresoReport(
        createEmptyCensusImportDiff(true),
        [row('P123456785', '08-07-2026 12:00')],
        withHistory
      );
      expect(result.discharges).toEqual([]);
      expect(result.reportEgresos).toMatchObject([{ run: 'P123456785' }]);
      expect(result.conflicts).toEqual([]);
    }
  );
  it('still discharges the same passport in an attached crib', () => {
    const rec = record('99.999.999-9');
    rec.beds.H5C1.clinicalCrib = occupant('P123456785');
    const result = applyEgresoReport(
      createEmptyCensusImportDiff(true),
      [row('p-123 456785', '08-07-2026 12:00')],
      rec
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
      const rec = record('99.999.999-9');
      const patient = { ...occupant('123.456-7'), clinicalEpisodeId: '777' };
      if (location === 'principal') rec.beds.H5C1 = patient;
      else rec.beds.H5C1.clinicalCrib = patient;
      const result = applyEgresoReport(
        createEmptyCensusImportDiff(true),
        [
          {
            ...row('1234567A', '08-07-2026 12:00'),
            encounterId: '777',
            exactEpisodeVerification: 'verified',
          },
        ],
        rec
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
