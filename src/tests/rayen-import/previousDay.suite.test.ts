import {
  historicalRecord,
  motherAndNewbornDiff,
  repository,
  resetPreviousDayAdmissionFixtures,
} from './previousDayAdmissionCorrections.fixtures';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import { previousDayAdmissionDays } from '@/features/rayen-import/workflow/previousDayAdmissionCorrections';
import {
  computePreviousDayEdits,
  fileCrossDayCorrections,
  verifyPreviousDayAdmissionPlacements,
} from '@/features/rayen-import/workflow/previousDayCorrections';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('previousDayAdmissionFichaFallback', () => {
  describe('previous-day admission Ficha fallback', () => {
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
          .mockResolvedValue(
            ['RUN: 10.000.106-3', '26/07/2026 10:00:00 Habitación 4 C2'].join('\n')
          ),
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
      // El separador clínico/estructural del servidor rechaza un patch mixto
      // («La edición mezcla cambios de cama con otros campos…»); ese patch mixto
      // dejaba TODAS las corridas marcadas «requiere una nueva captura».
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

      // La condición inaplicable se anticipa en la planificación (antes se
      // descubría post-commit y dejaba «requiere nueva captura» permanente).
      // Un día donde TODO quedó omitido no produce edición: confirmar no
      // escribiría nada y la casilla de aceptación era ruido en cada corrida.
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
      // Caso real del 31-08: Claudia ingresó de madrugada a NEO1, pero en el
      // censo del día previo NEO1 aún la ocupaba otra paciente. Antes esto se
      // descubría post-commit y dejaba «requiere una nueva captura» permanente.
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

      // Igual que arriba: la omisión total (cama ocupada por otra paciente) deja
      // el día fuera del plan — sin bloque «Modificar días previos» repetido en
      // cada sincronización para un cambio que jamás se aplicará.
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
