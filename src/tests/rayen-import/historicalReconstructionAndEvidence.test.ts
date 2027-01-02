import '~/eloisa-extension/censo/census-sync-horizon-runtime.js';
import '~/eloisa-extension/clinico/clinical-day-runtime.js';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import { resolveOccupiedBedTraceabilityChain } from '@/features/rayen-import/bedTraceabilityResolver';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { createClinicalHistoryReadPolicy } from '@/features/rayen-import/domain/clinicalHistoryReadPolicy';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import {
  computePreviousDayEdits,
  fileCrossDayCorrections,
} from '@/features/rayen-import/workflow/previousDayCorrections';
import {
  HISTORICAL_SYNC_UNSUPPORTED_MESSAGE,
  resolveSyncReportRequest,
} from '@/features/rayen-import/workflow/reportDateHelpers';
import { resolveCensusSyncTarget } from '@/shared/census/censusSyncTarget';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('historicalDepartureAtomicRepair', () => {
  const { evaluateDailyRecordClinicalAuthority } = createRequire(import.meta.url)(
    '../../../functions/lib/generated/sharedDailyRecordContracts.cjs'
  );
  const updatePartial = vi.fn<DailyRecordRepositoryPort['updatePartial']>();
  const save = vi.fn<DailyRecordRepositoryPort['save']>();
  const setup = (recoverChild: boolean) => {
    const mother = DataFactory.createMockPatient('R4', {
      patientName: 'Madre Sintética',
      rut: '1.000.119-6',
      clinicalEpisodeId: '1001',
      admissionDate: '2026-10-14',
      admissionTime: '10:00',
      clinicalCrib: DataFactory.createMockPatient('R4', {
        patientName: 'RN de Madre Sintética',
        rut: '',
        clinicalEpisodeId: '1002',
        bedMode: 'Cuna',
        admissionDate: '2026-10-15',
        admissionTime: '04:34',
        handoffNoteNightShift: 'Nota neonatal conservada',
      }),
    });
    const historical = DataFactory.createMockDailyRecord('2026-10-16', {
      beds: { R4: mother },
      lastUpdated: '2026-10-17T10:00:00Z',
      handoffNovedadesNightShift: 'Novedades conservadas',
      discharges: [
        DataFactory.createMockDischarge({
          bedId: 'R4',
          bedName: 'R4',
          patientName: mother.patientName,
          rut: mother.rut,
          clinicalEpisodeId: '1001',
          admissionDate: mother.admissionDate,
          movementDate: '2026-10-17',
          time: '00:19',
          originalData: { ...mother, clinicalCrib: undefined },
        }),
      ],
    });
    const repository = {
      updatePartial,
      save,
      getAuthoritativeForDate: vi.fn().mockResolvedValue(historical),
      getLocalForDateWithMeta: vi
        .fn()
        .mockResolvedValue({ record: null, writeState: 'none', hasPendingWrites: false }),
    } as unknown as DailyRecordRepositoryPort;
    const diff: CensusImportDiff = {
      admissions: [],
      updates: [],
      moves: [],
      discharges: [],
      conflicts: [],
      pendingAdministrativeDischarges: [],
      unchangedCount: 0,
      summary: {
        admissions: 0,
        updates: 0,
        moves: 0,
        discharges: 0,
        conflicts: 0,
        pendingAdministrativeDischarges: 0,
        unchanged: 0,
      },
      reportEgresos: [
        {
          run: recoverChild ? '' : mother.rut,
          encounterId: recoverChild ? '1002' : '1001',
          patientName: recoverChild ? mother.clinicalCrib!.patientName : mother.patientName,
          bedLabel: 'R4',
          destino: 'Domicilio',
          fechaEgreso: '17-10-2026 00:19',
          correctedDay: '2026-10-16',
          correctedTime: '00:19',
          kind: 'alta',
          status: 'Vivo',
          ...(recoverChild ? { fromClinicalCrib: true } : {}),
        },
      ],
    };
    return { repository, diff, historical };
  };

  describe('historical departure repair before the previous-night CUDYR batch', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-10-17T18:00:00Z'));
      vi.clearAllMocks();
      vi.mocked(save).mockImplementation(async record => ({
        date: record.date,
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
        confirmedRecord: record,
      }));
    });
    afterEach(() => vi.useRealTimers());

    it.each([true, false])(
      'commits a consistent historical census atomically; own RN departure known: %s',
      async recoverChild => {
        const { repository, diff, historical } = setup(recoverChild);
        const before = structuredClone(historical);
        const plan = await computePreviousDayEdits(repository, diff, '2026-10-17', true);
        expect(plan.edits).toHaveLength(1);
        expect(plan.reportEgresos).toHaveLength(1);
        const result = await fileCrossDayCorrections(
          repository,
          DataFactory.createMockDailyRecord('2026-10-17'),
          { ...diff, reportEgresos: plan.reportEgresos, previousDayEdits: plan.edits },
          '2026-10-17',
          true,
          () => 'unused',
          { actor: 'Operador sintético', syncRunId: 'run-1' }
        );
        expect(updatePartial).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledTimes(1);
        const [saved, version, options] = vi.mocked(save).mock.calls[0];
        expect(version).toBe(historical.lastUpdated);
        expect(options).toMatchObject({
          rayenStructuralWriteGuard: true,
          requireConfirmedRecord: true,
        });
        expect(evaluateDailyRecordClinicalAuthority(saved).status).toBe('ok');
        expect(saved.beds.R4.patientName).toBe('');
        expect(saved.handoffNovedadesNightShift).toBe(historical.handoffNovedadesNightShift);
        expect(saved.discharges[0]).toEqual(historical.discharges[0]);
        if (recoverChild) {
          expect(saved.beds.R4.clinicalCrib).toBeUndefined();
          expect(saved.discharges[1]).toMatchObject({
            clinicalEpisodeId: '1002',
            isNested: true,
            originalData: { handoffNoteNightShift: 'Nota neonatal conservada' },
          });
        } else {
          expect(saved.discharges).toHaveLength(1);
          expect(saved.beds.R4.clinicalCrib).toEqual(historical.beds.R4.clinicalCrib);
        }
        expect(historical).toEqual(before);
        expect(result.confirmed).toBe(1);
      }
    );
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
      'identifies past date %s as historical and rejects direct Layer 3A sync cleanly',
      day => {
        expect(resolveCensusSyncTarget(day, now).kind).toBe('historical');
        expect(() => resolveSyncReportRequest({ date: day } as DailyRecord, now)).toThrow(
          HISTORICAL_SYNC_UNSUPPORTED_MESSAGE
        );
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
      const policy = createClinicalHistoryReadPolicy(
        '2026-07-09',
        now
      )({
        version: 2,
        fingerprintVersion: 1,
        sources: {
          scales: {
            facts: [],
            lastFullValidationAt: '2026-10-15T17:00:00Z',
            lastFullValidationLookbackDays: 100,
          },
        },
      });
      expect(
        policy.lookbackDays ??
          extension.HhrClinicalDayRuntime.historyLookbackDays('2026-07-09', now)
      ).toBeGreaterThanOrEqual(100);
      expect(policy.fullValidationAt).toBeUndefined();
    });

    it('requests the actual date instead of silently truncating history at 180 days', () => {
      expect(createClinicalHistoryReadPolicy('2025-10-15', now)()).toMatchObject({
        lookbackDays: 367,
        fullValidationAt: now.toISOString(),
      });
    });

    it('uses the Rapa Nui calendar rather than UTC for historical coverage', () => {
      const evening = new Date('2026-10-16T02:00:00Z');
      expect(createClinicalHistoryReadPolicy('2026-07-09', evening)().lookbackDays).toBe(100);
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
  const dependencies = (reports: Record<string, string>) => ({
    fetchReport: async (id: string) => ({ base64: btoa(id) }),
    extractText: async (buffer: ArrayBuffer) => reports[new TextDecoder().decode(buffer)] ?? '',
  });
  const snapshot = (omitFirst: boolean): RayenCensusSnapshot => ({
    facilityId: 1342,
    capturedAt: NOW.toISOString(),
    isComplete: true,
    encounters: omitFirst ? sources.slice(1).reverse() : sources,
    activeBedAssignments: [{ encounterId: '142040', bedId: 'BOX4' }],
  });

  describe('live hospital-to-urgency movement chain', () => {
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
  });
});
