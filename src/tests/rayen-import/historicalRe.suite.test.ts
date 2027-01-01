import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { enrichReportOnlyDischarges } from '@/features/rayen-import/workflow/enrichReportOnlyDischarges';
import { relevantHistoricalReportRows } from '@/features/rayen-import/domain/historicalAdministrativeEvidence';
import { reconstructHistoricalSnapshotAtClose } from '@/features/rayen-import/workflow/historicalSnapshotReconstruction';
import {
  buildAppliedRayenSyncEvent,
  buildRayenSyncCoverage,
  completeRayenSyncEvent,
} from '@/features/rayen-import/workflow/rayenSyncHistory';
import { replanRayenStructure } from '@/features/rayen-import/workflow/replanRayenStructure';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeData } from '@/types/domain/movements';
import { describe, expect, it, vi } from 'vitest';

describe('historicalReconstructionPassportBoundary', () => {
  // A passport whose digits form the RUT of another person.
  const PASSPORT = 'P123456785';
  const RUT_WITH_SAME_DIGITS = '12.345.678-5';
  const UNRELATED_RUT = '10.000.013-K';

  const emptyRecord = { date: '2026-07-24', beds: {} } as DailyRecord;
  const encounter = (encounterId: string, run: string, name: string): RayenEncounter => ({
    encounterId,
    run,
    firstGivenName: name,
    firstFamilyName: 'Prueba',
    admissionDatetime: '2026-07-24T11:00:00-06:00',
  });
  const live = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-07-25T13:00:00-06:00',
    facilityId: 1342,
    isComplete: true,
    encounters,
  });
  const earlierCensusRow = (run: string) =>
    ({
      run,
      patientName: 'Fila Antigua',
      bedLabel: 'H2C1',
      fechaEgreso: '20-07-2026 10:00',
    }) as EgresoReportRow;
  const reviewedNames = (conflicts: { patientName?: string }[]) =>
    conflicts.map(conflict => conflict.patientName).sort();

  describe('historical reconstruction keeps a passport apart from the RUT its digits form', () => {
    it.each([RUT_WITH_SAME_DIGITS, UNRELATED_RUT])(
      'keeps one review item per patient when neither can be reconstructed (other RUT %s)',
      async otherRut => {
        const result = await reconstructHistoricalSnapshotAtClose(
          emptyRecord.date,
          live([encounter('900001', PASSPORT, 'Uno'), encounter('900002', otherRut, 'Dos')]),
          emptyRecord,
          [],
          { fetchReport: async () => ({ base64: '', error: 'sin informe' }) }
        );

        expect(result.snapshot.encounters).toEqual([]);
        expect(reviewedNames(result.conflicts)).toEqual(['Dos Prueba', 'Uno Prueba']);
      }
    );

    it.each([
      ['another person with the same digits', RUT_WITH_SAME_DIGITS, []],
      ['another person', UNRELATED_RUT, []],
      ['the same passport', 'p-123 456785', ['Fila Antigua']],
    ])(
      'an unlinked report row of an earlier census by %s blocks this day only when it is the patient',
      async (_label, rowDocument, expectedReviews) => {
        const oldRow = earlierCensusRow(rowDocument);

        const result = await reconstructHistoricalSnapshotAtClose(
          emptyRecord.date,
          live([encounter('900001', PASSPORT, 'Uno')]),
          emptyRecord,
          [oldRow],
          {
            fetchReport: async () => ({ base64: 'QQ==' }),
            extractText: async () =>
              `Flujo del Paciente Pasaporte: ${PASSPORT}\n24/07/2026 11:00:00 Servicio Estación Habitación 1 Básica C1`,
          }
        );

        expect(result.snapshot.encounters).toEqual([
          expect.objectContaining({
            encounterId: '900001',
            verifiedBedPlacement: expect.objectContaining({ bedId: 'H1C1' }),
          }),
        ]);
        expect(reviewedNames(result.conflicts)).toEqual(expectedReviews);
      }
    );

    const localBed = { bedId: 'H3C1', patientName: 'Local', rut: PASSPORT };
    const localCrib = {
      bedId: 'H3C1',
      patientName: 'Madre',
      rut: '11.111.111-1',
      clinicalCrib: { rut: PASSPORT, patientName: 'RN' },
    };
    it.each([
      ['local bed', RUT_WITH_SAME_DIGITS, localBed, 0],
      ['local bed', 'p-123 456785', localBed, 1],
      ['local crib', RUT_WITH_SAME_DIGITS, localCrib, 0],
      ['local crib', PASSPORT, localCrib, 1],
    ])(
      'a passport in a %s references the earlier-census row %s only when it is the same document',
      (_label, rowDocument, bed, referencedRows) => {
        const record = asStoredDailyRecordShape({ date: emptyRecord.date, beds: { H3C1: bed } });

        expect(
          relevantHistoricalReportRows([earlierCensusRow(rowDocument)], record.date, record, [])
        ).toHaveLength(referencedRows);
      }
    );
  });
});

describe('historicalRecordedNewbornDischarge', () => {
  const newborn: DischargeData = {
    id: 'synthetic-rn',
    bedId: 'H5C1',
    bedName: 'H5C1',
    bedType: 'Básica',
    patientName: 'Bebe Sintetico Perez',
    rut: '',
    clinicalEpisodeId: '700002',
    admissionDate: '2026-11-08',
    movementDate: '2026-11-10',
    time: '14:10',
    diagnosis: '',
    status: 'Vivo',
    isNested: true,
  };
  const mother: DischargeData = {
    ...newborn,
    id: 'synthetic-mother',
    patientName: 'Madre Sintetica Perez',
    rut: '11.111.111-1',
    clinicalEpisodeId: '700001',
    admissionDate: '2026-11-07',
    isNested: false,
  };
  const row: EgresoReportRow = {
    run: '7654321',
    servicio: '',
    edad: '',
    motivo: '',
    patientName: newborn.patientName,
    fechaEgreso: '10-11-2026  14:10',
    bedLabel: 'Cuna H5C1',
    destino: 'Domicilio',
    exactEpisodeVerification: 'unverified',
  };

  async function replay(discharges: DischargeData[], rows = [row]) {
    const record = DataFactory.createMockDailyRecord('2026-11-10', {
      beds: {},
      discharges,
      transfers: [],
      cma: [],
      activeExtraBeds: [],
    });
    const diff = await replanRayenStructure(
      record,
      {
        sourceSnapshot: {
          capturedAt: '2026-11-11T10:00:00-05:00',
          facilityId: 1342,
          isComplete: true,
          encounters: [],
        },
        egresoRows: rows,
        reportDate: record.date,
        isHistoricalDay: true,
        invalidEpisodeIds: new Set<string>(),
      },
      {
        dailyRecord: {
          getAuthoritativeForDate: async () => null,
        } as unknown as DailyRecordRepositoryPort,
        isAdmin: false,
        fetchPatientFlowReport: vi.fn(),
        fetchStatisticalDischarge: vi.fn(),
        lookupEgresos: async () => [],
      }
    );
    const structuralReview = {
      structureConfirmed: true,
      historicalCorrectionsPending: false,
      historicalCorrectionsRequireFreshCapture: false,
      snapshotComplete: diff.snapshotComplete === true,
      isolatedConflicts: diff.conflicts.length,
      issues: diff.conflicts.map(c => ({
        bedId: c.bedId,
        reason: c.code ?? ('unclassified' as const),
      })),
    };
    const event = completeRayenSyncEvent(
      buildAppliedRayenSyncEvent(
        {
          id: 'synthetic-run',
          by: 'test',
          sourceDate: record.date,
          startedAt: '2026-11-11T13:53:00Z',
        },
        diff,
        '2026-11-11T13:54:00Z'
      ),
      buildRayenSyncCoverage(0, [], '2026-11-11T13:54:00Z'),
      undefined,
      undefined,
      structuralReview
    );
    return { diff, event };
  }

  describe('historical recorded newborn discharge', () => {
    it('does not repeatedly require reconstruction of an already recorded newborn', async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { diff, event } = await replay([mother, newborn]);
        expect(event.structuralReview?.snapshotComplete).toBe(false);
        expect(diff.conflicts).toEqual([]);
        expect(event.status).toBe('complete');
        expect(diff.discharges).toEqual([]);
      }
    });
    it('does not let a newborn discharge cover the mother', async () => {
      const { event } = await replay(
        [newborn],
        [{ ...row, run: mother.rut, patientName: mother.patientName, bedLabel: 'H5C1' }]
      );
      expect(event.status).toBe('partial');
    });
    it('keeps indistinguishable twin folios in review', async () => {
      const { event } = await replay([newborn], [row, { ...row, run: '7654322' }]);
      expect(event.status).toBe('partial');
    });
    it.each([
      ['not recorded', [mother]],
      ['wrong time', [mother, { ...newborn, time: '14:11' }]],
      ['wrong bed', [mother, { ...newborn, bedId: 'H5C2' }]],
      ['wrong date', [mother, { ...newborn, movementDate: '2026-11-09' }]],
      ['different twin', [mother, { ...newborn, patientName: 'Otro Bebe Sintetico Perez' }]],
      ['principal is not newborn', [{ ...newborn, isNested: false }]],
      ['deleted', [mother, { ...newborn, deletedAt: '2026-11-10T20:00:00Z' }]],
      [
        'ambiguous twins',
        [mother, newborn, { ...newborn, id: 'twin', clinicalEpisodeId: '700003' }],
      ],
    ] as const)('preserves review: %s', async (_label, discharges) => {
      const { diff, event } = await replay([...discharges]);
      expect(diff.conflicts).toEqual(
        expect.arrayContaining([expect.objectContaining({ code: 'historical-reconstruction' })])
      );
      expect(event.status).toBe('partial');
      expect(diff.discharges).toEqual([]);
    });
  });
});

describe('historicalReportEpisodeRecovery', () => {
  const row: EgresoReportRow = {
    run: '12.345.678-5',
    patientName: 'Paciente Sintético',
    bedLabel: 'H3C1',
    servicio: 'Hospitalizados',
    edad: '40 años',
    destino: 'Domicilio',
    motivo: 'Alta',
    fechaEgreso: '21-09-2024 09:14',
  };
  const episode = {
    encId: '300',
    patientName: 'PACIENTE SINTETICO',
    startDate: '2024-09-20',
    endDate: '2024-09-21',
    active: false,
  };
  const pdf = (admission = '2 0 - 0 9 - 2 4', discharge = '2 1 - 0 9 - 2 4') => `
Informe Estadístico de Egreso Hospitalario
1.RUN:
1 2 3 4 5 6 7 8 - 5
24 INGRESO 0 1 - 0 0 ${admission} Hospitalizados Cuidados Medios 4 0 4
29 EGRESO 0 9 - 1 4 ${discharge} Domicilio 4 0 4
30 DÍAS ESTADIA 0 0 0 1 31 1) VIVO 2) FALLECIDO 1
`;
  const harness = () => ({
    allReportDays: true,
    lookupEgresos: vi.fn(async (targets: Array<{ encounterId: string }>) =>
      targets.map(t => ({
        run: row.run,
        encounterId: t.encounterId,
        egreso: t.encounterId ? { id: t.encounterId } : undefined,
      }))
    ),
    lookupHospitalizations: vi.fn().mockResolvedValue({ ok: true, episodes: [episode] }),
    fetchStatisticalDischarge: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
    extractText: vi.fn().mockResolvedValue(pdf()),
  });

  describe('historical administrative rows resolved through the report index', () => {
    it('omits a uniquely identified episode admitted after the selected night, without PDF work', async () => {
      const h = harness();
      const original = structuredClone(row);
      expect(await enrichReportOnlyDischarges([row], '2024-09-15', h)).toEqual([]);
      expect(h.fetchStatisticalDischarge).not.toHaveBeenCalled();
      expect(row).toEqual(original);
    });

    it('recovers an exact episode when the bulk clock assigns its discharge to the previous census', async () => {
      const h = harness();
      h.lookupHospitalizations.mockResolvedValue({
        ok: true,
        episodes: [{ ...episode, startDate: '2024-09-10' }],
      });
      h.extractText.mockResolvedValue(pdf('1 0 - 0 9 - 2 4'));
      const [result] = await enrichReportOnlyDischarges([row], '2024-09-15', h);
      expect(h.lookupEgresos).toHaveBeenLastCalledWith([{ run: row.run, encounterId: '300' }]);
      expect(result).toMatchObject({
        encounterId: '300',
        exactEpisodeVerification: 'verified',
        admissionDay: '2024-09-10',
        correctedDay: '2024-09-21',
        correctedTime: '09:14',
      });
    });

    it('keeps an admission in the next dawn belonging to the requested night', async () => {
      const h = harness();
      h.lookupHospitalizations.mockResolvedValue({
        ok: true,
        episodes: [{ ...episode, startDate: '2024-09-16' }],
      });
      h.extractText.mockResolvedValue(pdf('1 6 - 0 9 - 2 4'));
      expect(await enrichReportOnlyDischarges([row], '2024-09-15', h)).toEqual([
        expect.objectContaining({
          encounterId: '300',
          admissionDay: '2024-09-16',
          admissionTime: '01:00',
        }),
      ]);
    });

    it('does not replace a mother with her newborn sharing RUN and discharge day', async () => {
      const h = harness();
      h.lookupHospitalizations.mockResolvedValue({
        ok: true,
        episodes: [{ ...episode, patientName: 'RN de Paciente Sintetico' }],
      });
      expect(await enrichReportOnlyDischarges([row], '2024-09-15', h)).toEqual([
        { ...row, exactEpisodeVerification: 'unverified' },
      ]);
      expect(h.fetchStatisticalDischarge).not.toHaveBeenCalled();
    });

    it('can dismiss a future own-RUN discovery whose bulk name omits only the last surname', async () => {
      const h = harness();
      const partial = { ...row, patientName: 'Paciente Sintetico Perez' };
      h.lookupHospitalizations.mockResolvedValue({
        ok: true,
        episodes: [
          {
            ...episode,
            patientName: 'Paciente Sintetico Perez Gonzalez',
            identifierType: 2,
          },
        ],
      });
      expect(await enrichReportOnlyDischarges([partial], '2024-09-15', h)).toEqual([]);
      expect(h.fetchStatisticalDischarge).not.toHaveBeenCalled();
    });

    it.each(['maternal', 'past', 'ambiguous', 'short-name', 'crib'])(
      'never uses a partial name for uncertain identity or reconstruction: %s',
      async kind => {
        const h = harness();
        const partial = { ...row, patientName: 'Paciente Sintetico Perez' };
        const candidate = {
          ...episode,
          patientName: 'Paciente Sintetico Perez Gonzalez',
          identifierType: 2,
        };
        if (kind === 'maternal') candidate.identifierType = 4;
        if (kind === 'past') candidate.startDate = '2024-09-10';
        if (kind === 'short-name') {
          partial.patientName = 'Paciente Sintetico';
          candidate.patientName = 'Paciente Sintetico Perez';
        }
        if (kind === 'crib') partial.bedLabel = 'Cuna H3C1';
        h.lookupHospitalizations.mockResolvedValue({
          ok: true,
          episodes:
            kind === 'ambiguous' ? [candidate, { ...candidate, encId: '301' }] : [candidate],
        });
        expect(await enrichReportOnlyDischarges([partial], '2024-09-15', h)).toEqual([
          { ...partial, exactEpisodeVerification: 'unverified' },
        ]);
        expect(h.fetchStatisticalDischarge).not.toHaveBeenCalled();
      }
    );

    it.each(['Cuna H3C1', 'C-H3C1', 'CH3C1', 'C-R2', 'C-NEO1'])(
      'keeps an older RN in %s for maternal-link verification',
      async bedLabel => {
        const h = harness();
        h.lookupHospitalizations.mockResolvedValue({
          ok: true,
          episodes: [{ ...episode, startDate: '2024-09-10' }],
        });
        const crib = { ...row, bedLabel };
        expect(await enrichReportOnlyDischarges([crib], '2024-09-15', h)).toEqual([
          { ...crib, exactEpisodeVerification: 'unverified' },
        ]);
        expect(h.fetchStatisticalDischarge).not.toHaveBeenCalled();
      }
    );

    it('keeps ambiguity when two exact-name episodes share the reported discharge date', async () => {
      const h = harness();
      h.lookupHospitalizations.mockResolvedValue({
        ok: true,
        episodes: [episode, { ...episode, encId: '301' }],
      });
      expect(await enrichReportOnlyDischarges([row], '2024-09-15', h)).toEqual([
        { ...row, exactEpisodeVerification: 'unverified' },
      ]);
    });

    it.each([
      { ok: false, error: 'Session unavailable' },
      { ok: true, episodes: [] },
      { ok: true, episodes: [{ ...episode, patientName: undefined }] },
      { ok: true, episodes: [{ ...episode, startDate: '' }] },
      { ok: true, episodes: [{ ...episode, startDate: '2024-02-30' }] },
      { ok: true, episodes: [{ ...episode, endDate: '2024-09-22' }] },
    ])(
      'preserves unverified rows for incomplete, legacy or contradictory index evidence: %j',
      async result => {
        const h = harness();
        h.lookupHospitalizations.mockResolvedValue(result);
        expect(await enrichReportOnlyDischarges([row], '2024-09-15', h)).toEqual([
          { ...row, exactEpisodeVerification: 'unverified' },
        ]);
      }
    );

    it('keeps the row when the optional index rejects instead of failing other verified work', async () => {
      const h = harness();
      h.lookupHospitalizations.mockRejectedValue(new Error('Unavailable'));
      expect(await enrichReportOnlyDischarges([row], '2024-09-15', h)).toEqual([
        { ...row, exactEpisodeVerification: 'unverified' },
      ]);
    });

    it.each(['wrong-run', 'wrong-episode', 'pdf-identity', 'pdf-interval'])(
      'does not trust mismatching exact evidence: %s',
      async kind => {
        const h = harness();
        h.lookupHospitalizations.mockResolvedValue({
          ok: true,
          episodes: [{ ...episode, startDate: '2024-09-10' }],
        });
        h.extractText.mockResolvedValue(pdf('1 0 - 0 9 - 2 4'));
        if (kind === 'wrong-run')
          h.lookupEgresos.mockResolvedValue([
            { run: '11.111.111-1', encounterId: '300', egreso: { id: '300' } },
          ]);
        if (kind === 'wrong-episode')
          h.lookupEgresos.mockResolvedValue([
            { run: row.run, encounterId: '301', egreso: { id: '301' } },
          ]);
        if (kind === 'pdf-identity')
          h.extractText.mockResolvedValue(
            pdf().replace('1 2 3 4 5 6 7 8 - 5', '1 1 1 1 1 1 1 1 - 1')
          );
        if (kind === 'pdf-interval')
          h.extractText.mockResolvedValue(pdf('1 0 - 0 9 - 2 4', '2 2 - 0 9 - 2 4'));
        expect(await enrichReportOnlyDischarges([row], '2024-09-15', h)).toEqual([
          { ...row, exactEpisodeVerification: 'unverified' },
        ]);
      }
    );

    it('never converts a passport into a numeric RUN for either lookup', async () => {
      const h = harness();
      const passport = { ...row, run: 'A12345678' };
      expect(await enrichReportOnlyDischarges([passport], '2024-09-15', h)).toEqual([passport]);
      expect(h.lookupEgresos).not.toHaveBeenCalled();
      expect(h.lookupHospitalizations).not.toHaveBeenCalled();
    });

    it('does not add historical index reads to a current-day import', async () => {
      const h = { ...harness(), allReportDays: false };
      await enrichReportOnlyDischarges([row], '2024-09-21', h);
      expect(h.lookupHospitalizations).not.toHaveBeenCalled();
    });

    it('coalesces index reads for repeated rows of the same identity', async () => {
      const h = harness();
      expect(
        await enrichReportOnlyDischarges(
          [row, { ...row, diagnostico: 'Other diagnosis' }],
          '2024-09-15',
          h
        )
      ).toEqual([]);
      expect(h.lookupHospitalizations).toHaveBeenCalledTimes(1);
    });
  });
});
