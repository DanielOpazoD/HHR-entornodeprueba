import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import {
  applyCensusImportDiff,
  type ApplyContext,
} from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { clinicalAdmissionDay } from '@/features/rayen-import/domain/censusDayPolicy';
import { createDischargedEncounterMatcher } from '@/features/rayen-import/domain/censusDischargeHistory';
import { filterRecordedOutcomeActions } from '@/features/rayen-import/domain/filterRecordedOutcomeActions';
import { historicalEncounterFromLocal } from '@/features/rayen-import/domain/historicalEncounterFromLocal';
import {
  blockedPrincipalMoveConflict,
  feasiblePrincipalMoveSourceBedIds,
  finalizeAdmissionsAgainstAcceptedMoves,
} from '@/features/rayen-import/domain/principalBedMovePlan';
import { planRayenCensusImport } from '@/features/rayen-import/importRayenCensusUseCase';
import {
  extractTime,
  rayenToPatientData,
} from '@/features/rayen-import/mapping/rayenToPatientData';
import { previousDayAdmissionDays } from '@/features/rayen-import/workflow/previousDayAdmissionCorrections';
import {
  computePreviousDayEdits,
  fileCrossDayCorrections,
  verifyPreviousDayAdmissionPlacements,
} from '@/features/rayen-import/workflow/previousDayCorrections';
import { DailyRecordSchema } from '@/schemas/zod/dailyRecord';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { resolveClinicalDayForDateTime } from '@/utils/clinicalDayAdmissionUtils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  historicalRecord,
  motherAndNewbornDiff,
  repository,
  resetPreviousDayAdmissionFixtures,
} from './previousDayAdmissionCorrections.fixtures';

describe('previousDayAdmissionFichaFallback', () => {
  it('uses the Ficha admission location when the matching flow report has no movement rows', async () => {
    const admission = motherAndNewbornDiff.admissions[0];
    const source = {
      ...admission.source!,
      room: 'Habitación 5',
      bed: 'C2',
      admissionDatetime: '2026-07-26T03:27:00-06:00',
      verifiedBedPlacement: undefined,
    };
    const diff: CensusImportDiff = {
      ...motherAndNewbornDiff,
      admissions: [
        {
          ...admission,
          bedId: 'H5C2',
          patient: { ...admission.patient, bedId: 'H5C2', clinicalCrib: undefined },
          source,
        },
      ],
    };

    const verified = await verifyPreviousDayAdmissionPlacements(diff, '2026-07-26', {
      fetchReport: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
      extractText: vi.fn().mockResolvedValue(`RUN: ${source.run}`),
    });

    expect(verified.conflicts).toEqual([]);
    expect(verified.admissions[0].source?.verifiedBedPlacement).toEqual({
      source: 'ficha-admission-location',
      bedId: 'H5C2',
      changedAt: '2026-07-26T03:27:00',
    });
  });

  describe('when the first flow row is stamped around the admission time', () => {
    const verifyWithFirstRowAt = (rowTime: string) => {
      const admission = motherAndNewbornDiff.admissions[0];
      const source = {
        ...admission.source!,
        encounterId: '148000',
        room: 'Habitación 2',
        bed: 'C1',
        admissionDatetime: '2026-07-26T02:40:39.05-06:00',
        verifiedBedPlacement: undefined,
      };
      return verifyPreviousDayAdmissionPlacements(
        {
          ...motherAndNewbornDiff,
          admissions: [
            {
              ...admission,
              bedId: 'H2C1',
              patient: { ...admission.patient, bedId: 'H2C1', clinicalCrib: undefined },
              source,
            },
          ],
        },
        '2026-07-26',
        {
          fetchReport: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
          extractText: vi
            .fn()
            .mockResolvedValue(
              [`RUN: ${source.run}`, `26/07/2026 ${rowTime} Habitación 2 C1`].join('\n')
            ),
        }
      );
    };

    it.each(['02:40:38', '02:40:39', '02:39:45'])(
      'proves the night placement with a row at %s',
      async rowTime => {
        const verified = await verifyWithFirstRowAt(rowTime);

        expect(verified.admissions[0].source?.verifiedBedPlacement).toMatchObject({
          source: 'patient-flow-report',
          bedId: 'H2C1',
        });
        expect(verified.deferredHistoricalAdmissionBedIds).toBeUndefined();
      }
    );

    it('still ignores a row well before the admission', async () => {
      const verified = await verifyWithFirstRowAt('02:30:00');

      expect(verified.admissions[0].source?.verifiedBedPlacement).toBeUndefined();
      expect(verified.deferredHistoricalAdmissionBedIds).toEqual(['H2C1']);
    });
  });

  it('keeps the current-day admission without a conflict when only a later placement exists', async () => {
    const unverifiedDiff: CensusImportDiff = {
      ...motherAndNewbornDiff,
      conflicts: [
        {
          bedId: 'H4C1',
          code: 'historical-admission-evidence',
          reason: 'conflicto histórico anterior',
        },
      ],
      admissions: motherAndNewbornDiff.admissions.map(admission => ({
        ...admission,
        source: admission.source
          ? { ...admission.source, verifiedBedPlacement: undefined }
          : undefined,
      })),
    };

    const verified = await verifyPreviousDayAdmissionPlacements(unverifiedDiff, '2026-07-26', {
      fetchReport: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
      extractText: vi
        .fn()
        .mockResolvedValue(['RUN: 10.000.106-3', '26/07/2026 10:00:00 Habitación 4 C2'].join('\n')),
    });

    expect(verified.admissions[0].source?.verifiedBedPlacement).toBeUndefined();
    expect(verified.admissions[0].patient.admissionDate).toBe('2026-07-26');
    expect(verified.conflicts).toEqual([]);
  });

  it('keeps the current-day admission without a conflict when the pre-cutoff placement is outside HHR', async () => {
    const unverifiedDiff: CensusImportDiff = {
      ...motherAndNewbornDiff,
      admissions: motherAndNewbornDiff.admissions.map(admission => ({
        ...admission,
        source: admission.source
          ? { ...admission.source, verifiedBedPlacement: undefined }
          : undefined,
      })),
    };

    const verified = await verifyPreviousDayAdmissionPlacements(unverifiedDiff, '2026-07-26', {
      fetchReport: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
      extractText: vi
        .fn()
        .mockResolvedValue(
          [
            'RUN: 10.000.106-3',
            '26/07/2026 03:30:00 Recuperacion Pabellon P-R1',
            '26/07/2026 10:00:00 Habitación 4 C2',
          ].join('\n')
        ),
    });

    expect(verified.admissions[0].source?.verifiedBedPlacement).toBeUndefined();
    expect(verified.admissions[0].patient.admissionDate).toBe('2026-07-26');
    expect(verified.admissions[0].patient.admissionTime).toBe(
      unverifiedDiff.admissions[0].patient.admissionTime
    );
    expect(verified.conflicts).toEqual([]);
  });

  it('keeps the current-day admission without an alert when historical evidence is malformed', async () => {
    const admission = motherAndNewbornDiff.admissions[0];
    const verified = await verifyPreviousDayAdmissionPlacements(
      {
        ...motherAndNewbornDiff,
        admissions: [
          {
            ...admission,
            source: admission.source
              ? { ...admission.source, verifiedBedPlacement: undefined }
              : undefined,
          },
        ],
      },
      '2026-07-26',
      {
        fetchReport: vi.fn().mockResolvedValue({ base64: 'cGRm' }),
        extractText: vi
          .fn()
          .mockResolvedValue(
            ['RUN: 10.000.106-3', '31/02/2026 03:30:00 Habitación 4 C2'].join('\n')
          ),
      }
    );

    expect(verified.admissions[0].source?.verifiedBedPlacement).toBeUndefined();
    expect(verified.admissions[0].patient.admissionDate).toBe(
      motherAndNewbornDiff.admissions[0].patient.admissionDate
    );
    expect(verified.admissions[0].patient.admissionTime).toBe(
      motherAndNewbornDiff.admissions[0].patient.admissionTime
    );
    expect(verified.conflicts).toEqual([]);
    expect(previousDayAdmissionDays(verified, '2026-07-26')).toEqual([]);
  });
});

describe('previousDayCorrectionSplit', () => {
  const mixedDiff = (): CensusImportDiff => ({
    ...motherAndNewbornDiff,
    discharges: [
      {
        bedId: 'H2C1',
        rut: '10.000.134-9',
        patientName: 'Paciente Egresado',
        kind: 'alta',
        status: 'Vivo',
        correctedDay: '2026-07-25',
        correctedTime: '22:15',
      } as CensusImportDiff['discharges'][number],
    ],
    summary: { ...motherAndNewbornDiff.summary, discharges: 1 },
  });

  describe('fileCrossDayCorrections · escrituras puras por día', () => {
    beforeEach(resetPreviousDayAdmissionFixtures);
    afterEach(() => vi.useRealTimers());

    it('separa movimientos y camas: ningún patch mezcla el árbol de camas con otros campos', async () => {
      const diff = mixedDiff();
      const plan = await computePreviousDayEdits(repository, diff, '2026-07-26', false);
      expect(plan.edits.length).toBeGreaterThan(0);

      const result = await fileCrossDayCorrections(
        repository,
        {
          ...historicalRecord,
          date: '2026-07-26',
          beds: {
            H2C1: {
              ...EMPTY_PATIENT,
              bedId: 'H2C1',
              patientName: 'Paciente Egresado',
              rut: '10.000.134-9',
            },
          },
        },
        { ...diff, previousDayEdits: plan.edits },
        '2026-07-26',
        false,
        () => 'movement-id',
        { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
      );

      const calls = vi.mocked(repository.updatePartial).mock.calls;
      expect(calls.length).toBe(2);
      for (const [day, patch] of calls) {
        expect(day).toBe('2026-07-25');
        const keys = Object.keys(patch as Record<string, unknown>).sort();
        const touchesBeds = keys.some(key => key.startsWith('beds.'));
        const touchesOtherFields = keys.some(key => !key.startsWith('beds.'));
        expect(touchesBeds && touchesOtherFields).toBe(false);
        expect(keys).not.toContain('lastUpdated');
      }
      const movementsCall = calls.find(([, patch]) => 'discharges' in (patch as object));
      expect(Object.keys(movementsCall![1] as Record<string, unknown>).sort()).toEqual([
        'cma',
        'discharges',
        'transfers',
      ]);
      expect(result).toEqual({ confirmed: 1, durablyQueued: 0, omitted: [] });
    });

    it('accepts D-30 cross-day discharges and ignores D-31+ lookbacks in computePreviousDayEdits and fileCrossDayCorrections', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-07-26T18:00:00.000Z'));
      const d30Record: DailyRecord = { ...historicalRecord, date: '2026-06-26' };
      const d31Record: DailyRecord = { ...historicalRecord, date: '2026-06-25' };
      vi.mocked(repository.getAuthoritativeForDate).mockImplementation(async day => {
        if (day === '2026-06-26') return d30Record;
        if (day === '2026-06-25') return d31Record;
        return null;
      });
      const diff: CensusImportDiff = {
        ...motherAndNewbornDiff,
        admissions: [],
        discharges: [
          {
            bedId: 'H2C1',
            rut: '10.000.134-9',
            patientName: 'Paciente D30',
            kind: 'alta',
            status: 'Vivo',
            correctedDay: '2026-06-26',
            correctedTime: '18:00',
          } as CensusImportDiff['discharges'][number],
          {
            bedId: 'H2C2',
            rut: '10.000.135-7',
            patientName: 'Paciente D31',
            kind: 'alta',
            status: 'Vivo',
            correctedDay: '2026-06-25',
            correctedTime: '18:00',
          } as CensusImportDiff['discharges'][number],
        ],
        summary: { ...motherAndNewbornDiff.summary, admissions: 0, discharges: 2 },
      };

      const plan = await computePreviousDayEdits(repository, diff, '2026-07-26', true);
      expect(plan.edits.map(edit => edit.day)).toEqual(['2026-06-26']);
      expect(vi.mocked(repository.getAuthoritativeForDate)).toHaveBeenCalledWith('2026-06-26');
      expect(vi.mocked(repository.getAuthoritativeForDate)).not.toHaveBeenCalledWith('2026-06-25');

      const result = await fileCrossDayCorrections(
        repository,
        {
          ...historicalRecord,
          date: '2026-07-26',
          beds: {
            H2C1: {
              ...EMPTY_PATIENT,
              bedId: 'H2C1',
              patientName: 'Paciente D30',
              rut: '10.000.134-9',
            },
            H2C2: {
              ...EMPTY_PATIENT,
              bedId: 'H2C2',
              patientName: 'Paciente D31',
              rut: '10.000.135-7',
            },
          },
        },
        { ...diff, previousDayEdits: plan.edits },
        '2026-07-26',
        true,
        () => 'movement-id',
        { actor: 'Admin prueba', syncRunId: 'sync-run-lookback' }
      );

      expect(result).toEqual({ confirmed: 1, durablyQueued: 0, omitted: [] });
      const patchedDays = vi.mocked(repository.updatePartial).mock.calls.map(([day]) => day);
      expect(patchedDays).toEqual(['2026-06-26']);
    });

    it('writes historical mother/newborn episodes separately and preserves the RN nested scope', async () => {
      const sharedRun = '11.111.111-1';
      const reportEgresos: NonNullable<CensusImportDiff['reportEgresos']> = [
        {
          run: sharedRun,
          encounterId: '910001',
          patientName: 'Paciente Madre Sintética',
          bedLabel: 'H4C2',
          destino: 'Domicilio',
          fechaEgreso: '25-07-2026 16:44',
          correctedDay: '2026-07-25',
          correctedTime: '14:44',
          kind: 'alta',
          status: 'Vivo',
        },
        {
          run: sharedRun,
          encounterId: '910080',
          patientName: 'Rn De Paciente Madre Sintética',
          bedLabel: 'H4C2',
          destino: 'Domicilio',
          fechaEgreso: '25-07-2026 16:44',
          correctedDay: '2026-07-25',
          correctedTime: '14:44',
          kind: 'alta',
          status: 'Vivo',
          fromClinicalCrib: true,
        },
      ];
      const diff: CensusImportDiff = {
        ...motherAndNewbornDiff,
        admissions: [],
        reportEgresos,
        summary: { ...motherAndNewbornDiff.summary, admissions: 0 },
      };
      const plan = await computePreviousDayEdits(repository, diff, '2026-07-26', false);

      await fileCrossDayCorrections(
        repository,
        { ...historicalRecord, date: '2026-07-26' },
        { ...diff, previousDayEdits: plan.edits },
        '2026-07-26',
        false,
        () => 'movement-id',
        { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
      );

      const movementPatch = vi
        .mocked(repository.updatePartial)
        .mock.calls.find(([, patch]) => 'discharges' in (patch as object))?.[1] as {
        discharges: DailyRecord['discharges'];
      };
      expect(movementPatch.discharges).toHaveLength(2);
      expect(movementPatch.discharges.map(entry => entry.clinicalEpisodeId).sort()).toEqual([
        '910001',
        '910080',
      ]);
      expect(movementPatch.discharges.filter(entry => entry.isNested)).toHaveLength(1);
    });

    it('repairs a missing historical RN when the mother episode is already filed', async () => {
      const motherMovement = {
        id: 'manual-mother',
        rut: '11.111.111-1',
        patientName: 'Paciente Madre Sintética',
        clinicalEpisodeId: '910001',
        movementDate: '2026-07-25',
        time: '14:44',
        dischargeType: 'Domicilio (Habitual)',
        status: 'Vivo',
        bedId: 'H4C2',
      } as DailyRecord['discharges'][number];
      const partialRecord = { ...historicalRecord, discharges: [motherMovement] };
      vi.mocked(repository.getAuthoritativeForDate).mockImplementation(async day =>
        day === '2026-07-25' ? partialRecord : null
      );
      const diff: CensusImportDiff = {
        ...motherAndNewbornDiff,
        admissions: [],
        reportEgresos: [
          {
            run: '11.111.111-1',
            encounterId: '910001',
            patientName: 'Paciente Madre Sintética',
            bedLabel: 'H4C2',
            destino: 'Domicilio',
            fechaEgreso: '25-07-2026 16:44',
            correctedDay: '2026-07-25',
            correctedTime: '14:44',
            kind: 'alta',
            status: 'Vivo',
          },
          {
            run: '11.111.111-1',
            encounterId: '910080',
            patientName: 'Rn De Paciente Madre Sintética',
            bedLabel: 'H4C2',
            destino: 'Domicilio',
            fechaEgreso: '25-07-2026 16:44',
            correctedDay: '2026-07-25',
            correctedTime: '14:44',
            kind: 'alta',
            status: 'Vivo',
            fromClinicalCrib: true,
          },
        ],
        summary: { ...motherAndNewbornDiff.summary, admissions: 0 },
      };
      const plan = await computePreviousDayEdits(repository, diff, '2026-07-26', false);

      expect(plan.reportEgresos).toEqual([
        expect.objectContaining({ encounterId: '910080', fromClinicalCrib: true }),
      ]);
      await fileCrossDayCorrections(
        repository,
        { ...historicalRecord, date: '2026-07-26' },
        { ...diff, reportEgresos: plan.reportEgresos, previousDayEdits: plan.edits },
        '2026-07-26',
        false,
        () => 'movement-id',
        { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
      );
      const movementPatch = vi
        .mocked(repository.updatePartial)
        .mock.calls.find(([, patch]) => 'discharges' in (patch as object))?.[1] as {
        discharges: DailyRecord['discharges'];
      };
      expect(movementPatch.discharges).toHaveLength(2);
      expect(
        movementPatch.discharges.find(entry => entry.clinicalEpisodeId === '910080')
      ).toMatchObject({ isNested: true });
    });

    it('omite (con motivo visible en el plan) el RN cuando la madre histórica ya conserva otro recién nacido', async () => {
      const recordWithDifferentCrib: DailyRecord = {
        ...historicalRecord,
        beds: {
          H4C1: {
            ...motherAndNewbornDiff.admissions[0].patient,
            clinicalCrib: {
              ...EMPTY_PATIENT,
              bedId: 'H4C1',
              patientName: 'RN histórico distinto',
              clinicalEpisodeId: 'existing-crib',
            },
          },
        },
      };
      vi.mocked(repository.getForDate).mockImplementation(async day =>
        day === '2026-07-25' ? recordWithDifferentCrib : null
      );
      const plan = await computePreviousDayEdits(
        repository,
        motherAndNewbornDiff,
        '2026-07-26',
        false
      );

      expect(plan.edits).toEqual([]);

      const result = await fileCrossDayCorrections(
        repository,
        { ...historicalRecord, date: '2026-07-26' },
        { ...motherAndNewbornDiff, previousDayEdits: plan.edits },
        '2026-07-26',
        false,
        () => 'movement-id',
        { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
      );

      expect(result).toEqual({ confirmed: 0, durablyQueued: 0, omitted: [] });
      expect(repository.updatePartial).not.toHaveBeenCalled();
    });

    it('omite el ingreso histórico cuando la cama del día previo la ocupa otro paciente (caso NEO1)', async () => {
      const occupiedHistorical: DailyRecord = {
        ...historicalRecord,
        beds: {
          H4C1: {
            ...EMPTY_PATIENT,
            bedId: 'H4C1',
            patientName: 'Ocupante Histórica Real',
            rut: '1.000.107-2',
            clinicalEpisodeId: 'occupant-ep',
          },
        },
      };
      vi.mocked(repository.getForDate).mockImplementation(async day =>
        day === '2026-07-25' ? occupiedHistorical : null
      );
      const plan = await computePreviousDayEdits(
        repository,
        motherAndNewbornDiff,
        '2026-07-26',
        false
      );

      expect(plan.edits).toEqual([]);

      const result = await fileCrossDayCorrections(
        repository,
        { ...historicalRecord, date: '2026-07-26' },
        { ...motherAndNewbornDiff, previousDayEdits: plan.edits },
        '2026-07-26',
        false,
        () => 'movement-id',
        { actor: 'Enfermera prueba', syncRunId: 'sync-run' }
      );

      expect(result).toEqual({ confirmed: 0, durablyQueued: 0, omitted: [] });
      expect(repository.updatePartial).not.toHaveBeenCalled();
    });
  });
});

describe('previousDayLocalBedEvidence', () => {
  it('maps local sex to Rayen labels without guessing indeterminate values', () => {
    const patient = motherAndNewbornDiff.admissions[0].patient;

    expect(historicalEncounterFromLocal({ ...patient, biologicalSex: 'Femenino' })).toMatchObject({
      administrativeSex: 'Mujer',
      gender: 'Femenina',
    });
    expect(historicalEncounterFromLocal({ ...patient, biologicalSex: 'Masculino' })).toMatchObject({
      administrativeSex: 'Hombre',
      gender: 'Masculino',
    });
    expect(
      historicalEncounterFromLocal({ ...patient, biologicalSex: 'Indeterminado' })
    ).toMatchObject({ administrativeSex: undefined, gender: undefined });
  });

  it('uses the already-recorded mother before requesting a patient-flow PDF', async () => {
    const admission = motherAndNewbornDiff.admissions[0];
    const mother = {
      ...admission.patient,
      admissionDate: '2026-07-25',
      admissionTime: '18:00',
      clinicalCrib: undefined,
    };
    const updateDiff: CensusImportDiff = {
      ...motherAndNewbornDiff,
      admissions: [],
      updates: [
        {
          bedId: 'H4C1',
          rut: mother.rut,
          patientName: mother.patientName,
          patient: mother,
          changes: [{ field: 'clinicalCrib', from: undefined, to: admission.patient.clinicalCrib }],
          source: admission.source,
        },
      ],
      summary: { ...motherAndNewbornDiff.summary, admissions: 0, updates: 1 },
    };
    const previousDayRecord: DailyRecord = {
      ...historicalRecord,
      beds: { H4C1: mother },
    };
    const fetchReport = vi.fn();

    const verified = await verifyPreviousDayAdmissionPlacements(updateDiff, '2026-07-26', {
      fetchReport,
      loadHistoricalRecord: async day => (day === '2026-07-25' ? previousDayRecord : null),
    });

    expect(fetchReport).not.toHaveBeenCalled();
    expect(verified.conflicts).toEqual([]);
    expect(verified.previousDayAdmissionCandidates).toEqual([
      expect.objectContaining({
        bedId: 'H4C1',
        source: expect.objectContaining({
          encounterId: '143100',
          verifiedBedPlacement: expect.objectContaining({
            source: 'local-census-history',
            bedId: 'H4C1',
          }),
        }),
      }),
    ]);
  });

  it('defers placement when a matching episode comes from a different census date', async () => {
    const verified = await verifyPreviousDayAdmissionPlacements(
      motherAndNewbornDiff,
      '2026-07-26',
      {
        fetchReport: vi.fn(),
        loadHistoricalRecord: async () => ({
          ...historicalRecord,
          date: '2026-07-24',
          beds: { H4C1: motherAndNewbornDiff.admissions[0].patient },
        }),
      }
    );
    expect(verified.admissions[0].source?.verifiedBedPlacement).toBeUndefined();
    expect(verified.deferredHistoricalAdmissionBedIds).toContain('H4C1');
  });

  it('falls back to the official report when the historical census cannot be read', async () => {
    const admission = motherAndNewbornDiff.admissions[0];
    const fetchReport = vi.fn().mockResolvedValue({ base64: 'AQ==' });

    const verified = await verifyPreviousDayAdmissionPlacements(
      motherAndNewbornDiff,
      '2026-07-26',
      {
        fetchReport,
        extractText: async () =>
          [
            `Paciente: Miduc Tuki RUN: ${admission.source?.run}`,
            '26/07/2026 03:27:00 Servicio Habitación 4 Básica H4C1',
          ].join('\n'),
        loadHistoricalRecord: async () => {
          throw new Error('offline cache');
        },
      }
    );

    expect(fetchReport).toHaveBeenCalledWith(admission.source?.encounterId);
    expect(verified.conflicts).toEqual([]);
    expect(verified.admissions[0].source?.verifiedBedPlacement).toEqual(
      expect.objectContaining({ source: 'patient-flow-report', bedId: 'H4C1' })
    );
  });

  it('does not reuse a historical bed from another episode of the same patient', async () => {
    const admission = motherAndNewbornDiff.admissions[0];
    const previousEpisodeRecord: DailyRecord = {
      ...historicalRecord,
      beds: {
        H4C1: {
          ...admission.patient,
          clinicalCrib: undefined,
          clinicalEpisodeId: '142999',
        },
      },
    };
    const fetchReport = vi.fn().mockResolvedValue({ base64: 'AQ==' });

    const verified = await verifyPreviousDayAdmissionPlacements(
      motherAndNewbornDiff,
      '2026-07-26',
      {
        fetchReport,
        extractText: async () =>
          [
            `Paciente: Miduc Tuki RUN: ${admission.source?.run}`,
            '26/07/2026 03:27:00 Servicio Habitación 4 Básica H4C1',
          ].join('\n'),
        loadHistoricalRecord: async () => previousEpisodeRecord,
      }
    );

    expect(fetchReport).toHaveBeenCalledOnce();
    expect(verified.conflicts).toEqual([]);
    expect(verified.admissions[0].source?.verifiedBedPlacement?.source).toBe('patient-flow-report');
  });
});

describe('principalBedMovePlan', () => {
  const REFERENCE = new Date('2026-07-24T12:00:00-06:00');
  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: '142040',
    run: '111111111',
    firstGivenName: 'Paciente',
    firstFamilyName: 'Anterior',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'Neo 1',
    bed: 'Neo1',
    admissionDatetime: '2026-07-23T13:21:41-06:00',
    ...overrides,
  });
  const patientAt = (source: RayenEncounter, bedId: string): PatientData => ({
    ...rayenToPatientData(source, REFERENCE).patient,
    bedId,
  });
  const recordWith = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2026-07-24',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  it('rejects an admission when the expected source-bed move was not accepted', () => {
    const source = encounter({ encounterId: '142099', run: '222222222' });
    const patient = patientAt(source, 'NEO1');
    const current = recordWith({ NEO1: patientAt(encounter(), 'NEO1') });
    const admission = { bedId: 'NEO1', patient, isCma: false, source };

    expect(finalizeAdmissionsAgainstAcceptedMoves(current, [admission], [])).toMatchObject({
      admissions: [],
      conflicts: [{ bedId: 'NEO1', code: 'occupied-local-bed' }],
    });
    expect(
      finalizeAdmissionsAgainstAcceptedMoves(
        current,
        [admission],
        [
          {
            fromBedId: 'NEO1',
            toBedId: 'H2C2',
            rut: '111111111',
            patientName: 'Paciente Anterior',
            source: encounter(),
          },
        ]
      ).admissions
    ).toEqual([admission]);
  });

  const occupied = { NEO1: patientAt(encounter(), 'NEO1'), H2C2: patientAt(encounter(), 'H2C2') };

  it('supports a chain ending in a free bed and a closed swap', () => {
    expect(
      feasiblePrincipalMoveSourceBedIds(
        [
          { sourceBedId: 'NEO1', targetBedId: 'H2C2' },
          { sourceBedId: 'H2C2', targetBedId: 'H2C1' },
        ],
        occupied
      )
    ).toEqual(new Set(['NEO1', 'H2C2']));
    expect(
      feasiblePrincipalMoveSourceBedIds(
        [
          { sourceBedId: 'NEO1', targetBedId: 'H2C2' },
          { sourceBedId: 'H2C2', targetBedId: 'NEO1' },
        ],
        occupied
      )
    ).toEqual(new Set(['NEO1', 'H2C2']));
  });

  it('rejects a blocked chain and duplicate destination claims', () => {
    expect(
      feasiblePrincipalMoveSourceBedIds(
        [
          { sourceBedId: 'NEO1', targetBedId: 'H2C2' },
          { sourceBedId: 'H2C2', targetBedId: 'H2C1' },
        ],
        { ...occupied, H2C1: patientAt(encounter(), 'H2C1') }
      )
    ).toEqual(new Set());
    expect(
      feasiblePrincipalMoveSourceBedIds(
        [
          { sourceBedId: 'NEO1', targetBedId: 'H2C2' },
          { sourceBedId: 'H2C1', targetBedId: 'H2C2' },
        ],
        { NEO1: occupied.NEO1, H2C1: patientAt(encounter(), 'H2C1') }
      )
    ).toEqual(new Set());
  });

  it('keeps a duplicate-target move visible even when the target bed is free', () => {
    const source = encounter();
    const movingPatient = patientAt(source, 'NEO1');

    expect(
      blockedPrincipalMoveConflict(
        recordWith({ NEO1: movingPatient }),
        'NEO1',
        'H2C2',
        movingPatient,
        source
      )
    ).toMatchObject({
      bedId: 'H2C2',
      code: 'principal-bed-collision',
      blockedMove: { fromBedId: 'NEO1', toBedId: 'H2C2' },
    });
  });
});

describe('producedRecordValidity', () => {
  const REFERENCE = new Date('2020-06-01T12:00:00-06:00');
  const NOW = new Date(2020, 5, 1, 15, 30, 0);

  const makeCtx = (): ApplyContext => {
    let n = 0;
    return { idFactory: () => `id-${++n}`, now: NOW, syncRunId: 'validity-run' };
  };

  const makeRecord = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2020-06-01',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '2020-06-01T08:00:00.000Z',
    dateTimestamp: new Date(2020, 5, 1).getTime(),
    activeExtraBeds: [],
  });

  const enc = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'E1',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1980-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H1',
    bed: 'C2',
    admissionDatetime: '2020-05-01T10:00:00-06:00',
    diagnosis: 'Neumonía',
    ...overrides,
  });

  const seedBed = (encounter: RayenEncounter): [string, PatientData] => {
    const { patient, bedId } = rayenToPatientData(encounter, REFERENCE);
    return [bedId ?? '', patient];
  };

  it('a record produced by apply passes the HHR Zod schema and keeps dateTimestamp', () => {
    const encA = enc();
    const encB = enc({
      encounterId: 'ECMA',
      run: '10001226',
      firstGivenName: 'Ines',
      firstFamilyName: 'Leiva',
      service: 'Área quirúrgica indiferenciada',
      room: 'CMA R1',
      bed: 'CMAR1',
    });
    const [bedA, patA] = seedBed(encA);
    const [bedB, patB] = seedBed(encB);
    const current = makeRecord({ [bedA]: patA, [bedB]: patB });

    const snapshot: RayenCensusSnapshot = {
      capturedAt: '2020-06-01T20:00:00-06:00',
      facilityId: 1342,
      isComplete: true,
      encounters: [
        enc({
          encounterId: 'C',
          run: '56333576',
          firstGivenName: 'Carlos',
          firstFamilyName: 'Vasquez',
          room: 'H2',
          bed: 'C1',
        }),
        { ...encB, hasMedicalDischarge: true },
      ],
    };

    const planned = planRayenCensusImport({ current, snapshot, reference: REFERENCE }).diff;
    const diff = applyEgresoReport(
      planned,
      [
        {
          run: encA.run,
          patientName: 'ANA PEREZ',
          bedLabel: bedA,
          servicio: encA.service ?? '',
          edad: '40',
          destino: 'Domicilio',
          motivo: 'Alta hospitalaria',
          fechaEgreso: '01-06-2020  15:30',
        },
      ],
      current
    );
    const { record, applied } = applyCensusImportDiff(current, diff, makeCtx());

    expect(applied.admissions).toBe(1);
    expect(applied.discharges).toBe(1);
    expect(diff.summary.pendingAdministrativeDischarges).toBe(1);
    expect(record.discharges).toHaveLength(1);
    expect(record.beds[bedB]?.patientName).toBe(patB.patientName);

    const result = DailyRecordSchema.safeParse(record);
    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.success).toBe(true);
    expect(record.dateTimestamp).toBe(current.dateTimestamp);
  });
});

describe('rayenAdmissionWallClock', () => {
  const encounter = (admissionDatetime?: string): RayenEncounter => ({
    encounterId: 'episode-synthetic',
    run: 'TEST-0001',
    firstGivenName: 'Caso',
    firstFamilyName: 'Sintético',
    admissionDatetime,
  });

  describe('admission wall clock across mapper and nursing-day policy', () => {
    it.each([
      ['2026-07-08T02:30:00Z', '2026-07-07', '20:30', '2026-07-07'],
      ['2026-07-08T02:30:00-03:00', '2026-07-07', '23:30', '2026-07-07'],
      ['2026-07-08T14:19:46-06:00', '2026-07-08', '14:19', '2026-07-08'],
      ['2026-07-08T14:19:46', '2026-07-08', '14:19', '2026-07-08'],
      ['08/07/2026 14:19', '2026-07-08', '14:19', '2026-07-08'],
      ['2026-07-08T08:30:00Z', '2026-07-08', '02:30', '2026-07-07'],
      ['2026-01-08T02:30:00Z', '2026-01-07', '21:30', '2026-01-07'],
    ])('maps %s without confusing calendar and clinical days', (raw, date, time, clinicalDay) => {
      const source = encounter(raw);
      const { patient } = rayenToPatientData(source);
      expect(patient.admissionDate).toBe(date);
      expect(patient.admissionTime).toBe(time);
      expect(extractTime(raw)).toBe(time);
      expect(clinicalAdmissionDay(source)).toBe(clinicalDay);
      expect(resolveClinicalDayForDateTime(patient.admissionDate, patient.admissionTime)).toBe(
        clinicalDay
      );
    });

    it.each([undefined, '', 'not-a-date', '2026-02-31T10:00:00Z'])(
      'does not persist an invalid admission: %s',
      raw => {
        const { patient } = rayenToPatientData(encounter(raw));
        expect(patient.admissionDate).toBe('');
        expect(patient.admissionTime).toBe('');
      }
    );

    it('does not invent an admission time from a date-only value', () => {
      const { patient } = rayenToPatientData(encounter('2026-07-08'));
      expect(patient.admissionDate).toBe('2026-07-08');
      expect(patient.admissionTime).toBe('');
    });

    it.each(['2026-07-08', '2026-07-08T00:00:00Z', '2026-07-08T00:00:00-03:00'])(
      'keeps birthDate %s as a calendar date',
      birthDate => {
        const { patient } = rayenToPatientData({ ...encounter('2026-07-08T02:30:00Z'), birthDate });
        expect(patient.birthDate).toBe('2026-07-08');
        expect(patient.admissionDate).toBe('2026-07-07');
      }
    );
  });

  describe('legacy outcome timestamp identity', () => {
    const source = encounter('2026-07-08T02:30:00Z');
    const record = asStoredDailyRecordShape({
      date: '2026-07-07',
      beds: {},
      transfers: [],
      cma: [],
      discharges: [
        {
          rut: source.run,
          originalData: {
            ...EMPTY_PATIENT,
            rut: source.run,
            admissionDate: '2026-07-07',
            admissionTime: '20:30',
          },
        },
      ],
    });

    it('recognizes a recorded local admission timestamp from UTC evidence', () => {
      expect(createDischargedEncounterMatcher(record)(source)).toBe(true);
      expect(createDischargedEncounterMatcher(record)(encounter('2026-07-08T03:30:00Z'))).toBe(
        false
      );
    });

    it('does not propose an already recorded outcome a second time', () => {
      const diff = {
        admissions: [],
        updates: [],
        moves: [],
        discharges: [{ rut: source.run, source }],
      } as unknown as CensusImportDiff;
      expect(filterRecordedOutcomeActions(record, diff).discharges).toEqual([]);
    });
  });
});
