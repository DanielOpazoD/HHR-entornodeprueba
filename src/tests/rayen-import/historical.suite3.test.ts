import '~/eloisa-extension/censo/census-sync-horizon-runtime.js';
import '~/eloisa-extension/clinico/clinical-day-runtime.js';
import { EMPTY_PATIENT } from '@/constants/patient';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveOccupiedBedTraceabilityChain } from '@/features/rayen-import/bedTraceabilityResolver';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { resolveClinicalHistoryReadPolicy } from '@/features/rayen-import/domain/clinicalHistoryReadPolicy';
import { resolveCensusSyncTarget } from '@/features/rayen-import/domain/historicalCensusSync';
import { reconstructHistoricalSnapshotAtClose } from '@/features/rayen-import/domain/historicalSnapshotReconstruction';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { resolveSyncReportRequest } from '@/features/rayen-import/hooks/reportDateHelpers';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('historicalSnapshotReconstructionIdentity', () => {
  const emptyRecord = { date: '2026-07-24', beds: {} } as DailyRecord;
  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-07-25T13:00:00-06:00',
    facilityId: 1342,
    isComplete: true,
    encounters: [
      {
        encounterId: '142040',
        run: '11.111.111-1',
        firstGivenName: 'Paciente',
        firstFamilyName: 'Trazable',
        admissionDatetime: '2026-07-24T11:00:00-06:00',
      },
    ],
  };

  describe('historical reconstruction identity and clinical-day guards', () => {
    it.each([
      ['17-10-2026 00:19', 0],
      ['18-10-2026 00:19', 1],
      ['invalid', 1],
    ])(
      'scopes an unlinked discharge %s to its census without hiding invalid dates',
      async (fechaEgreso, expected) => {
        const result = await reconstructHistoricalSnapshotAtClose(
          '2026-10-17',
          { ...snapshot, encounters: [] },
          { ...emptyRecord, date: '2026-10-17' },
          [{ run: '11.111.111-1', patientName: 'RN Prueba', fechaEgreso } as EgresoReportRow],
          { fetchReport: vi.fn(), extractText: vi.fn() }
        );
        expect(result.conflicts).toHaveLength(expected);
      }
    );

    it('accepts an exact numeric passport printed under Número de Identificación', async () => {
      const current = DataFactory.createMockDailyRecord('2026-01-01', {
        ...emptyRecord,
        beds: {
          R2: {
            ...createEmptyPatient('R2'),
            patientName: 'Paciente Trazable',
            rut: '9876543',
            documentType: 'Pasaporte',
            clinicalEpisodeId: '142040',
          },
        },
      });
      const result = await reconstructHistoricalSnapshotAtClose(
        current.date,
        { ...snapshot, encounters: [{ ...snapshot.encounters[0], run: '9876543' }] },
        current,
        [],
        {
          fetchReport: async () => ({ base64: 'QQ==' }),
          extractText: async () =>
            'Número de Identificación: 9876543\n24/07/2026 11:00:00 Servicio Estación Recuperación 2 Intermedia R2',
        }
      );
      expect(result.conflicts).toEqual([]);
      expect(result.snapshot.encounters[0]?.run).toBe('9876543');
    });

    it.each(['E9876543', 'F9876543'])(
      'compares the complete foreign identifier in historical flow reports: %s',
      async printedIdentifier => {
        const foreignSnapshot = {
          ...snapshot,
          encounters: [{ ...snapshot.encounters[0], run: 'E9876543' }],
        };
        const result = await reconstructHistoricalSnapshotAtClose(
          emptyRecord.date,
          foreignSnapshot,
          emptyRecord,
          [],
          {
            fetchReport: async () => ({ base64: 'QQ==' }),
            extractText: async () =>
              `Flujo del Paciente Número de Identificación: ${printedIdentifier}\n24/07/2026 11:00:00 Servicio Estación Recuperación 2 Intermedia R2`,
          }
        );
        if (printedIdentifier === 'E9876543') {
          expect(result.conflicts).toEqual([]);
          expect(result.snapshot.encounters[0]).toMatchObject({
            run: 'E9876543',
            verifiedBedPlacement: { bedId: 'R2' },
          });
        } else {
          expect(result.conflicts).toHaveLength(1);
          expect(result.snapshot.encounters).toEqual([]);
        }
      }
    );

    it('rejects a report-backed clinical crib when its maternal relationship would be lost', async () => {
      const cribRecord = asStoredDailyRecordShape({
        date: '2026-07-24',
        beds: {
          H2C1: {
            patientName: '',
            clinicalCrib: {
              patientName: 'RN de Madre',
              rut: '55.555.555-5',
              clinicalEpisodeId: '142901',
              admissionDate: '2026-07-24',
            },
          },
        },
      });
      const rows = [
        {
          run: '55.555.555-5',
          encounterId: '142901',
          patientName: 'RN de Madre',
          bedLabel: 'H2C1',
          servicio: 'Pediatría',
          edad: '1 día',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: '25-07-2026 11:30',
        },
      ] satisfies EgresoReportRow[];
      const fetchReport = vi.fn();

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        { ...snapshot, encounters: [] },
        cribRecord,
        rows,
        { fetchReport }
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(result.conflicts).toEqual([
        expect.objectContaining({ reason: expect.stringContaining('vínculo materno') }),
      ]);
    });

    it('rejects contradictory RUNs for the same live and administrative episode', async () => {
      const rows = [
        {
          run: '66.666.666-6',
          encounterId: '142040',
          patientName: 'Otra Identidad',
          bedLabel: 'H2C2',
          servicio: 'AMQI',
          edad: '40 años',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: '25-07-2026 11:30',
        },
      ] satisfies EgresoReportRow[];
      const fetchReport = vi.fn();

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        snapshot,
        emptyRecord,
        rows,
        { fetchReport }
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(result.conflicts).toEqual([
        expect.objectContaining({ reason: expect.stringContaining('contradice') }),
      ]);
    });

    it('rejects contradictory RUNs for the same local and administrative episode', async () => {
      const localRecord = DataFactory.createMockDailyRecord('2026-07-24', {
        beds: {
          NEO1: {
            ...createEmptyPatient('NEO1'),
            patientName: 'Paciente Local',
            rut: '11.111.111-1',
            clinicalEpisodeId: '142040',
            admissionDate: '2026-07-23',
          },
        },
      });
      const rows = [
        {
          run: '66.666.666-6',
          encounterId: '142040',
          patientName: 'Otra Identidad',
          bedLabel: 'NEO1',
          servicio: 'AMQI',
          edad: '40 años',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: '25-07-2026 11:30',
        },
      ] satisfies EgresoReportRow[];
      const fetchReport = vi.fn();

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        { ...snapshot, encounters: [] },
        localRecord,
        rows,
        { fetchReport }
      );

      expect(fetchReport).not.toHaveBeenCalled();
      expect(result.snapshot.encounters).toEqual([]);
      expect(result.conflicts).toEqual([
        expect.objectContaining({ reason: expect.stringContaining('contradice') }),
      ]);
    });

    it('does not shift an already corrected early-morning discharge back a second clinical day', async () => {
      const rows = [
        {
          run: '11.111.111-1',
          encounterId: '142040',
          patientName: 'Paciente Trazable',
          bedLabel: 'NEO1',
          servicio: 'AMQI',
          edad: '40 años',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: 'sin usar',
          correctedDay: '2026-07-24',
          correctedTime: '03:00',
        },
      ] satisfies EgresoReportRow[];
      const historicalSnapshot = {
        ...snapshot,
        encounters: [{ ...snapshot.encounters[0], admissionDatetime: '2026-07-23T13:00:00-06:00' }],
      };
      const historicalFlow = `
Flujo del Paciente RUN: 111111111
23/07/2026 13:00:00 Servicio Estación Neo 1 Básica Neo1
`;

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-23',
        historicalSnapshot,
        { ...emptyRecord, date: '2026-07-23' },
        rows,
        {
          fetchReport: async () => ({ base64: 'QQ==' }),
          extractText: async () => historicalFlow,
        }
      );

      expect(result.conflicts).toEqual([]);
      expect(result.snapshot.encounters).toEqual([
        expect.objectContaining({ encounterId: '142040' }),
      ]);
    });

    it('shows one review item when an incomplete report row and a local episode name the same RUN', async () => {
      const localRecord = DataFactory.createMockDailyRecord('2026-07-24', {
        beds: {
          NEO1: {
            ...createEmptyPatient('NEO1'),
            patientName: 'Paciente Duplicado',
            rut: '77.777.777-7',
            clinicalEpisodeId: '142889',
            admissionDate: '2026-07-23',
          },
        },
      });
      const rows = [
        {
          run: '77.777.777-7',
          encounterId: '',
          patientName: 'Paciente Duplicado',
          bedLabel: 'NEO1',
          servicio: 'AMQI',
          edad: '40 años',
          destino: 'Domicilio',
          motivo: 'Alta',
          fechaEgreso: '25-07-2026 11:30',
        },
      ] satisfies EgresoReportRow[];

      const result = await reconstructHistoricalSnapshotAtClose(
        '2026-07-24',
        { ...snapshot, encounters: [] },
        localRecord,
        rows,
        { fetchReport: vi.fn() }
      );

      expect(result.conflicts).toEqual([
        expect.objectContaining({
          code: 'historical-reconstruction',
          patientName: 'Paciente Duplicado',
          source: expect.objectContaining({ encounterId: '142889' }),
        }),
      ]);
    });
  });
});

describe('historicalSyncEvidencePolicy', () => {
  const extension = globalThis as typeof globalThis & {
    HhrCensusSyncHorizonRuntime: { isSupportedTargetDay: (day: string, at: Date) => boolean };
    HhrClinicalDayRuntime: { historyLookbackDays: (day: string, at: Date) => number };
  };

  describe('evidence-driven historical synchronization', () => {
    const now = new Date('2026-10-15T18:00:00Z');

    it.each(['2026-10-14', '2026-09-15', '2026-08-15', '2026-07-09', '2025-10-15'])(
      'keeps HHR and the extension aligned for past date %s without promising available evidence',
      day => {
        expect(resolveCensusSyncTarget(day, now).kind).toBe('historical');
        expect(extension.HhrCensusSyncHorizonRuntime.isSupportedTargetDay(day, now)).toBe(true);
        expect(resolveSyncReportRequest({ date: day } as DailyRecord, now).range).toEqual({
          dateStart: day,
          dateEnd: '2026-10-16',
        });
      }
    );

    it.each(['2026-10-16', '2026-02-31', '', '15-10-2026'])(
      'rejects future or invalid dates consistently: %s',
      day => {
        expect(resolveCensusSyncTarget(day, now).kind).toBe('unsupported');
        expect(extension.HhrCensusSyncHorizonRuntime.isSupportedTargetDay(day, now)).toBe(false);
      }
    );

    it('keeps a repeated historical read wide enough after its successful baseline', () => {
      const policy = resolveClinicalHistoryReadPolicy(
        {
          version: 2,
          fingerprintVersion: 1,
          sources: {
            scales: {
              facts: [],
              lastFullValidationAt: '2026-10-15T17:00:00Z',
              lastFullValidationLookbackDays: 100,
            },
          },
        },
        '2026-07-09',
        now
      );
      expect(
        policy.lookbackDays ??
          extension.HhrClinicalDayRuntime.historyLookbackDays('2026-07-09', now)
      ).toBeGreaterThanOrEqual(100);
      expect(policy.fullValidationAt).toBeUndefined();
    });

    it('requests the actual date instead of silently truncating history at 180 days', () => {
      expect(resolveClinicalHistoryReadPolicy(undefined, '2025-10-15', now)).toMatchObject({
        lookbackDays: 367,
        fullValidationAt: now.toISOString(),
      });
    });

    it('uses the Rapa Nui calendar rather than UTC for historical coverage', () => {
      const evening = new Date('2026-10-16T02:00:00Z'); // still 15 October in Rapa Nui
      expect(resolveClinicalHistoryReadPolicy(undefined, '2026-07-09', evening).lookbackDays).toBe(
        100
      );
    });
  });
});

describe('historicalUrgencyBedChain', () => {
  const NOW = new Date('2026-10-15T13:00:00-05:00');
  const encounter = (
    encounterId: string,
    run: string,
    bed: string,
    admissionDatetime: string
  ): RayenEncounter => ({
    encounterId,
    run,
    firstGivenName: 'Paciente',
    firstFamilyName: encounterId,
    service: 'Area Medico Quirurgica Indiferenciada',
    room: bed,
    bed,
    admissionDatetime,
  });
  const sources = [
    encounter('142040', '111111111', 'H6C1', '2026-10-05T17:05:00-05:00'),
    encounter('142041', '222222222', 'H6C1', '2026-10-12T11:42:00-05:00'),
    encounter('142042', '333333333', 'R3', '2026-10-15T00:01:00-05:00'),
    encounter('142043', '444444444', 'B1UEA', '2026-10-14T21:30:00-05:00'),
  ];
  const patient = (source: RayenEncounter, bedId: string): PatientData => ({
    ...EMPTY_PATIENT,
    bedId,
    patientName: `Paciente ${source.encounterId}`,
    clinicalEpisodeId: source.encounterId,
    rut: source.run,
    admissionDate: source.admissionDatetime!.slice(0, 10),
    admissionTime: source.admissionDatetime!.slice(11, 16),
    handoffNote: `nota-${source.encounterId}`,
  });
  const currentRecord = (): DailyRecord => ({
    date: '2026-10-14',
    beds: { H6C1: patient(sources[0], 'H6C1'), R3: patient(sources[1], 'R3') },
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: '',
  });
  const flowReports = (lastLocation = 'BOX 4 UEA'): Record<string, string> => ({
    '142040': `RUN: 111111111
05/10/2026 17:05:00 Servicio Hospitalizados H6C1
15/10/2026 01:00:00 Area Medico Quirurgica Hospitalizacion Urgencias BOX 4 UEA Media ${lastLocation}
15/10/2026 08:00:00 Servicio Hospitalizados H3C1`,
    '142041': `RUN: 222222222
12/10/2026 11:42:00 Servicio Hospitalizados R3
15/10/2026 01:10:00 Servicio Hospitalizados H6C1
15/10/2026 09:00:00 Servicio Hospitalizados H2C1`,
    '142042': `RUN: 333333333
15/10/2026 00:01:00 Servicio Hospitalizados R3`,
    '142043': `RUN: 444444444
14/10/2026 21:30:00 Area Medico Quirurgica Hospitalizacion Urgencias BOX 1 UEA Media BOX 1 UEA`,
  });
  const dependencies = (reports = flowReports()) => ({
    fetchReport: async (id: string) => ({ base64: btoa(id) }),
    extractText: async (buffer: ArrayBuffer) => reports[new TextDecoder().decode(buffer)] ?? '',
  });
  const plan = async (
    current: DailyRecord,
    snapshot: RayenCensusSnapshot,
    reports = flowReports()
  ) => {
    const reconstructed = await reconstructHistoricalSnapshotAtClose(
      current.date,
      snapshot,
      current,
      [],
      dependencies(reports)
    );
    return {
      reconstructed,
      diff: reconcileCensus(current, reconstructed.snapshot, { reference: NOW }),
    };
  };
  const apply = (current: DailyRecord, diff: ReturnType<typeof reconcileCensus>) =>
    applyCensusImportDiff(current, diff, {
      now: NOW,
      syncRunId: 'synthetic-historical-urgency',
      idFactory: () => 'synthetic-move',
    });
  const snapshot = (omitFirst: boolean): RayenCensusSnapshot => ({
    facilityId: 1342,
    capturedAt: NOW.toISOString(),
    isComplete: true,
    encounters: omitFirst ? sources.slice(1).reverse() : sources,
    activeBedAssignments: [{ encounterId: '142040', bedId: 'BOX4' }],
  });

  describe('historical hospital-to-urgency movement chain', () => {
    it("does not let today's pavilion location suppress yesterday's verified hospital episode", async () => {
      const current = { ...currentRecord(), beds: { H6C1: patient(sources[0], 'H6C1') } };
      const captured = {
        ...snapshot(false),
        encounters: [{ ...sources[0], room: 'P-R1', bed: 'P-R1' }],
        activeBedAssignments: [{ encounterId: '142040', bedId: 'P-R1' }],
      };
      const reports = {
        '142040': `RUN: 111111111
14/10/2026 20:00:00 Servicio Hospitalizados H6C1
15/10/2026 08:30:00 Servicio Recuperacion Pabellon P-R1`,
      };
      const { reconstructed, diff } = await plan(current, captured, reports);
      expect(reconstructed.conflicts).toEqual([]);
      expect(reconstructed.snapshot.activeBedAssignments).toEqual([]);
      expect(reconstructed.snapshot.encounters[0]).toMatchObject({ room: 'H6C1', bed: 'H6C1' });
      expect(diff.activeClinicalEpisodeIds).toContain('142040');
      expect(diff).toMatchObject({ conflicts: [], moves: [], discharges: [] });
    });

    it.each([
      ['2026-10-14', '2026-10-15', '02:00:00', '01:00:00', '03:00:00'],
      ['2026-10-14', '2026-10-15', '13:00:00', '07:59:59', '08:00:00'],
      ['2026-10-16', '2026-10-17', '11:00:00', '08:30:00', '09:00:00'],
    ])(
      'bounds live conflict evidence by capture and the nursing handoff (%s %s %s)',
      async (day, nextDay, captureTime, moveTime, futureTime) => {
        const current = { ...currentRecord(), date: day };
        const captured = {
          ...snapshot(false),
          encounters: sources.slice(0, 2),
          capturedAt: `${nextDay}T${captureTime}-05:00`,
        };
        const reportDate = nextDay.split('-').reverse().join('/');
        const reports = {
          '142040': `RUN: 111111111
${day.split('-').reverse().join('/')} 20:00:00 Servicio Hospitalizados H6C1
${reportDate} ${moveTime} Servicio Hospitalizados H1C1
${reportDate} ${futureTime} Servicio Hospitalizados H3C1`,
        };
        const replan = (source: RayenCensusSnapshot) =>
          reconcileCensus(current, source, { reference: NOW });
        const resolved = await resolveOccupiedBedTraceabilityChain(
          current,
          captured,
          replan(captured),
          dependencies(reports),
          replan
        );
        expect(resolved.diff.conflicts).toEqual([]);
        expect(resolved.diff.moves).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ fromBedId: 'H6C1', toBedId: 'H1C1' }),
            expect.objectContaining({ fromBedId: 'R3', toBedId: 'H6C1' }),
          ])
        );
        expect(resolved.snapshot.encounters[0].verifiedBedPlacement?.changedAt).toBe(
          `${nextDay}T${moveTime}`
        );
      }
    );

    it.each([false, true])(
      'resolves the night chain, preserves notes and converges (Ficha omission: %s)',
      async omitFirst => {
        const current = currentRecord();
        const before = structuredClone(current);
        const captured = snapshot(omitFirst);
        const { reconstructed, diff } = await plan(current, captured);
        expect(reconstructed.conflicts).toEqual([]);
        expect(diff.conflicts).toEqual([]);
        expect(diff.moves).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ fromBedId: 'H6C1', toBedId: 'BOX4' }),
            expect.objectContaining({ fromBedId: 'R3', toBedId: 'H6C1' }),
          ])
        );
        expect(diff.admissions.map(entry => entry.bedId)).toEqual(
          expect.arrayContaining(['R3', 'BOX1'])
        );
        const applied = apply(current, diff);
        expect(applied.skipped).toEqual([]);
        expect(applied.record.beds.BOX4).toMatchObject({
          clinicalEpisodeId: '142040',
          handoffNote: 'nota-142040',
        });
        expect(applied.record.beds.H6C1).toMatchObject({
          clinicalEpisodeId: '142041',
          handoffNote: 'nota-142041',
        });
        expect(applied.record.beds.R3).toMatchObject({
          clinicalEpisodeId: '142042',
          admissionDate: '2026-10-15',
          admissionTime: '00:01',
        });
        expect(applied.record.beds.BOX1.clinicalEpisodeId).toBe('142043');
        expect(applied.record.discharges).toEqual([]);
        expect(current).toEqual(before);
        const repeated = await plan(applied.record, captured);
        expect(repeated.reconstructed.conflicts).toEqual([]);
        expect(repeated.diff).toMatchObject({
          moves: [],
          admissions: [],
          discharges: [],
          conflicts: [],
        });
      }
    );

    it.each(['BOX 5 UEA', 'DESCONOCIDA'])(
      'keeps the occupied chain intact when the official destination is %s',
      async destination => {
        const current = currentRecord();
        const { reconstructed, diff } = await plan(
          current,
          snapshot(false),
          flowReports(destination)
        );
        expect(reconstructed.conflicts).toHaveLength(1);
        expect(diff.conflicts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ bedId: 'H6C1' }),
            expect.objectContaining({ bedId: 'R3' }),
          ])
        );
        const applied = apply(current, diff);
        expect(applied.record.beds.H6C1.clinicalEpisodeId).toBe('142040');
        expect(applied.record.beds.R3.clinicalEpisodeId).toBe('142041');
        expect(applied.record.discharges).toEqual([]);
      }
    );
  });
});
