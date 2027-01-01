import type { ClinicalFillPatchOperation } from '@/features/rayen-import/clinicalFillRunner';
import type { RayenEncounter } from '@/features/rayen-import/contracts/rayenSnapshot';
import {
  isHistoricalPatchOnlyQueued,
  persistHistoricalOccupancyCorrection,
} from '@/features/rayen-import/workflow/historicalCorrectionPersistence';
import { rebuildClinicalEnrichmentOperations } from '@/features/rayen-import/workflow/rebuildClinicalEnrichmentOperations';
import {
  assertRayenCensusPersistenceConfirmed,
  isRayenCensusWriteSettled,
} from '@/features/rayen-import/workflow/rayenCensusPersistenceGuard';
import {
  ageFromBirthDate,
  cleanDiagnosis,
  formatRun,
  mapBiologicalSex,
  normalizeOptionalPersonName,
  rayenToPatientData,
  toTitleCaseName,
} from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import { asStoredDailyRecordShape, DataFactory } from '@/tests/factories/DataFactory';
import { buildMockDailyRecordRepository } from '@/tests/factories/dailyRecordRepositoryMock';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { describe, expect, it, vi } from 'vitest';

describe('rayenToPatientData', () => {
  const REFERENCE = new Date('2026-07-08T12:00:00-06:00'); // Hospital calendar day

  const baseEncounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: '141119',
    run: '100001314',
    firstGivenName: 'Cogube Alabedil',
    firstFamilyName: 'Paci',
    secondFamilyName: 'Lateb',
    birthDate: '1974-05-18T00:00:00',
    administrativeSex: 'Mujer',
    gender: 'Femenina',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H1',
    bed: 'C2',
    admissionDatetime: '2026-07-08T14:19:46-06:00',
    diagnosis:
      'Problemas relacionados con otras circunstancias legales (Ingreso) (solicitud hospitalización)',
    ...overrides,
  });

  describe('helpers', () => {
    it('formatRun formats a raw RUN with dots and dash', () => {
      expect(formatRun('100001314')).toBe('10.000.131-4');
      expect(formatRun('12345678K')).toBe('12.345.678-K');
    });

    it('ageFromBirthDate computes whole years against a reference', () => {
      expect(ageFromBirthDate('1974-05-18T00:00:00', REFERENCE)).toBe('52');
      expect(ageFromBirthDate('1974-12-01', REFERENCE)).toBe('51'); // birthday not yet reached
      expect(ageFromBirthDate(undefined, REFERENCE)).toBe('');
    });

    it('uses clinically useful day, month and year precision for pediatric ages', () => {
      const reference = new Date('2026-07-21T12:00:00-06:00');

      expect(ageFromBirthDate('2026-07-21', reference)).toBe('0d');
      expect(ageFromBirthDate('2026-07-01', reference)).toBe('20d');
      expect(ageFromBirthDate('2026-05-16', reference)).toBe('2m 5d');
      expect(ageFromBirthDate('2026-01-21', reference)).toBe('6m');
      expect(ageFromBirthDate('2024-08-21', reference)).toBe('23m');
      expect(ageFromBirthDate('2024-04-21', reference)).toBe('2a 3m');
      expect(ageFromBirthDate('2022-08-21', reference)).toBe('3a 11m');
      expect(ageFromBirthDate('2022-07-21', reference)).toBe('4');
    });

    it('counts a clamped month anniversary at the end of a shorter month', () => {
      expect(ageFromBirthDate('2026-01-31', new Date('2026-02-28T12:00:00-05:00'))).toBe('1m 0d');
      expect(ageFromBirthDate('2026-08-31', new Date('2026-09-30T12:00:00-05:00'))).toBe('1m 0d');
      expect(ageFromBirthDate('2026-01-31', new Date('2026-02-27T12:00:00-05:00'))).toBe('27d');
    });

    it('rejects impossible and future birth dates', () => {
      expect(ageFromBirthDate('2026-02-31', REFERENCE)).toBe('');
      expect(ageFromBirthDate('2027-01-01', REFERENCE)).toBe('');
    });

    it('mapBiologicalSex maps administrative sex / gender text', () => {
      expect(mapBiologicalSex('Mujer', 'Femenina')).toBe('Femenino');
      expect(mapBiologicalSex('Hombre', 'Masculino')).toBe('Masculino');
      expect(mapBiologicalSex(undefined, undefined)).toBe('Indeterminado');
    });

    it('cleanDiagnosis strips Rayen suffixes', () => {
      expect(cleanDiagnosis('Pielonefritis Aguda (Ingreso) (solicitud hospitalización)')).toBe(
        'Pielonefritis Aguda'
      );
    });

    it('toTitleCaseName capitalizes each word regardless of input casing', () => {
      expect(toTitleCaseName('JUAN PÉREZ')).toBe('Juan Pérez');
      expect(toTitleCaseName('mopéf-josé del pino')).toBe('Mopéf-José Del Pino');
      expect(toTitleCaseName(undefined)).toBe('');
    });

    it('toTitleCaseName colapsa los espacios internos del relleno de Rayen', () => {
      // El doble espacio del caso real («Janor  Urgencias Aluce») venía de unir
      // dos campos donde uno traía relleno; trim() solo limpiaba los extremos.
      expect(toTitleCaseName('  JANOR   ALUCE  ')).toBe('Janor Aluce');
    });

    it('treats Rayen missing-name placeholders as an empty optional name', () => {
      expect(normalizeOptionalPersonName('Noinformado')).toBe('');
      expect(normalizeOptionalPersonName('NO INFORMADO')).toBe('');
      expect(normalizeOptionalPersonName('Sin información')).toBe('');
      expect(normalizeOptionalPersonName('ÑIREHUAO')).toBe('Ñirehuao');
    });
  });

  describe('rayenToPatientData', () => {
    it('maps a real-service encounter to PatientData with split names and formatted RUN', () => {
      const { patient, isCma, bedId } = rayenToPatientData(baseEncounter(), REFERENCE);
      expect(bedId).toBe('H1C2');
      expect(isCma).toBe(false);
      expect(patient.bedId).toBe('H1C2');
      expect(patient.clinicalEpisodeId).toBe('141119');
      expect(patient.rut).toBe('10.000.131-4');
      expect(patient.patientName).toBe('Cogube Alabedil Paci Lateb');
      expect(patient.firstName).toBe('Cogube Alabedil');
      expect(patient.lastName).toBe('Paci');
      expect(patient.secondLastName).toBe('Lateb');
      expect(patient.birthDate).toBe('1974-05-18');
      expect(patient.age).toBe('52');
      expect(patient.biologicalSex).toBe('Femenino');
      expect(patient.admissionDate).toBe('2026-07-08');
      expect(patient.admissionTime).toBe('14:19');
      expect(patient.pathology).toBe('Problemas relacionados con otras circunstancias legales');
      expect(patient.isUPC).toBe(false);
      expect(patient.isIsolated).toBe(false);
    });

    it('no arrastra al censo el marcador de urgencias que Rayen deja entre los nombres', () => {
      // Caso real (01-09, cama H2C2): Rayen entregaba «Janor  Urgencias» como
      // nombres del paciente y el censo mostraba «Janor Urgencias Aluce
      // Bibipobef» en vez de «Janor Aluce Bibipobef».
      const { patient } = rayenToPatientData(
        baseEncounter({
          firstGivenName: 'JANOR ',
          nextGivenNames: 'URGENCIAS',
          firstFamilyName: 'ALUCE',
          secondFamilyName: 'BIBIPOBEF',
        }),
        REFERENCE
      );

      expect(patient.patientName).toBe('Janor Aluce Bibipobef');
      expect(patient.firstName).toBe('Janor');
      expect(patient.lastName).toBe('Aluce');
      expect(patient.secondLastName).toBe('Bibipobef');
    });

    it('si TODOS los nombres de pila son marcadores, quedan vacíos y el paciente se identifica por apellidos', () => {
      // Contrato declarado (seguimiento de #295): un ingreso registrado solo con el
      // marcador del punto de atención no tiene nombre de pila real. Inventar uno
      // sería peor; conservar «Urgencias» como nombre también. Queda vacío y visible
      // por apellidos, igual que un nombre de pila no informado.
      const { patient } = rayenToPatientData(
        baseEncounter({
          firstGivenName: 'URGENCIAS',
          nextGivenNames: '',
          firstFamilyName: 'ALUCE',
          secondFamilyName: 'BIBIPOBEF',
        }),
        REFERENCE
      );

      expect(patient.firstName).toBe('');
      expect(patient.patientName).toBe('Aluce Bibipobef');
      expect(patient.lastName).toBe('Aluce');
    });

    it('solo poda la palabra completa: nunca mutila un nombre real que la contenga', () => {
      // La poda es por token exacto (mismo criterio que los placeholders de
      // Rayen). Un nombre legítimo debe sobrevivir intacto.
      const { patient } = rayenToPatientData(
        baseEncounter({
          firstGivenName: 'Urgencio',
          nextGivenNames: 'Sapunar',
          firstFamilyName: 'Sapunar',
          secondFamilyName: '',
        }),
        REFERENCE
      );

      expect(patient.firstName).toBe('Urgencio Sapunar');
      expect(patient.lastName).toBe('Sapunar');
    });

    it('maps the principal Ficha Medico diagnosis and its CIE-10 code', () => {
      const { patient } = rayenToPatientData(
        baseEncounter({
          diagnosis: 'Neumonía bacteriana',
          diagnosisCode: 'J15.9',
          diagnosisDescription: 'Neumonía bacteriana, no especificada',
        }),
        REFERENCE
      );

      expect(patient.pathology).toBe('Neumonía bacteriana');
      expect(patient.cie10Code).toBe('J15.9');
      expect(patient.cie10Description).toBe('Neumonía bacteriana, no especificada');
    });

    it('omits both CIE-10 fields when the source code contains only whitespace', () => {
      const { patient } = rayenToPatientData(
        baseEncounter({ diagnosisCode: '   ', diagnosisDescription: 'Descripción huérfana' }),
        REFERENCE
      );

      expect(patient.cie10Code).toBeUndefined();
      expect(patient.cie10Description).toBeUndefined();
    });

    it('maps the isolation flag from the encounter', () => {
      const { patient } = rayenToPatientData(
        baseEncounter({
          isIsolated: true,
          isolationType: 'Gotas',
          isolationMicroorganism: 'Virus Influenza B',
        }),
        REFERENCE
      );

      expect(patient.isIsolated).toBe(true);
      expect(patient.isolationType).toBe('Gotas');
      expect(patient.isolationMicroorganism).toBe('Virus Influenza B');
    });

    it('maps the treating physician and only an explicitly configured HHR specialty', () => {
      const { patient } = rayenToPatientData(
        baseEncounter({
          treatingPhysicianId: '7947',
          treatingPhysicianName: 'Angelica Vargas',
          treatingPhysicianSpecialty: 'Psiquiatría',
        }),
        REFERENCE
      );

      expect(patient.treatingPhysicianId).toBe('7947');
      expect(patient.treatingPhysicianName).toBe('Angelica Vargas');
      expect(patient.specialty).toBe('Psiquiatría');
    });

    it('keeps isolation metadata absent when only the active flag is available', () => {
      const { patient } = rayenToPatientData(baseEncounter({ isIsolated: true }), REFERENCE);

      expect(patient.isIsolated).toBe(true);
      expect(patient.isolationType).toBeUndefined();
      expect(patient.isolationMicroorganism).toBeUndefined();
    });

    it('drops stale isolation metadata when the encounter is inactive', () => {
      const { patient } = rayenToPatientData(
        baseEncounter({
          isIsolated: false,
          isolationType: 'Gotas',
          isolationMicroorganism: 'Virus Influenza B',
        }),
        REFERENCE
      );

      expect(patient.isIsolated).toBe(false);
      expect(patient.isolationType).toBeUndefined();
      expect(patient.isolationMicroorganism).toBeUndefined();
    });

    it('normalizes names to Title Case regardless of the casing Rayen returns', () => {
      const { patient } = rayenToPatientData(
        baseEncounter({
          firstGivenName: 'JUAN CARLOS',
          firstFamilyName: 'DE LA FUENTE',
          secondFamilyName: ' ÑIREHUAO',
        }),
        REFERENCE
      );
      expect(patient.firstName).toBe('Juan Carlos');
      expect(patient.lastName).toBe('De La Fuente');
      expect(patient.secondLastName).toBe('Ñirehuao');
      expect(patient.patientName).toBe('Juan Carlos De La Fuente Ñirehuao');
    });

    it('omits a missing second surname placeholder from identity fields and full name', () => {
      const { patient } = rayenToPatientData(
        baseEncounter({
          firstGivenName: 'LAURADELCARMEN',
          firstFamilyName: 'TINU',
          secondFamilyName: 'Noinformado',
        }),
        REFERENCE
      );

      expect(patient.secondLastName).toBe('');
      expect(patient.patientName).toBe('Lauradelcarmen Tinu');
    });

    it('defaults a synced patient to status "Estable"', () => {
      const { patient } = rayenToPatientData(baseEncounter(), REFERENCE);
      expect(patient.status).toBe('Estable');
    });

    it('flags CMA but never auto-classifies a synced patient as UPC (defaults to non-UPC)', () => {
      const { patient, isCma, bedId } = rayenToPatientData(
        baseEncounter({ room: 'CMA R1', bed: 'CMAR1', service: 'Área quirúrgica indiferenciada' }),
        REFERENCE
      );
      expect(isCma).toBe(true);
      expect(bedId).toBe('CMA_R1');
      // The bed is UTI, but sync must not mark the patient UPC — the nurse categorizes that in HHR.
      expect(patient.isUPC).toBe(false);
    });

    it('leaves bedId empty when the location is unmappable', () => {
      const { patient, bedId } = rayenToPatientData(
        baseEncounter({ room: 'ZZ', bed: 'QQ' }),
        REFERENCE
      );
      expect(bedId).toBeNull();
      expect(patient.bedId).toBe('');
    });
  });

  it('preserves a foreign identifier including its letter prefix during census synchronization', () => {
    const mapped = rayenToPatientData(baseEncounter({ run: 'E9876543' }), REFERENCE).patient;
    expect(mapped.rut).toBe('E9876543');
    expect(mapped.documentType).toBe('Pasaporte');
    expect(formatRun('E9876543')).toBe('E9876543');
  });
});

describe('rayenWriteResultQuestions', () => {
  /**
   * Rayen asks its own two questions of a write result (W14-D1-5b): is the structure settled
   * (confirmed by the server, or stored with no server), and did a cross-day patch only stay in
   * this computer's queue. The shapes are the ones the shipped producers return (parity table).
   */
  const DATE = '2026-11-17';

  const confirmed: DailyRecordWriteResult = {
    date: DATE,
    savedHere: true,
    state: 'confirmed',
    localCopy: 'current',
  };
  const storedHere: DailyRecordWriteResult = {
    date: DATE,
    savedHere: true,
    state: 'local',
    cause: 'stored',
  };
  const staleConfirmation: DailyRecordWriteResult = {
    date: DATE,
    savedHere: false,
    state: 'confirmed',
    localCopy: 'stale',
    userSafeMessage: 'Los cambios ya quedaron guardados en el servidor, pero no la copia local.',
    blockingError: new Error('copia local sin actualizar'),
  };
  const heldForReview: DailyRecordWriteResult = {
    date: DATE,
    savedHere: true,
    state: 'held',
    reason: 'needs_review',
    userSafeMessage: 'Los cambios se guardaron localmente, pero requieren revisión manual.',
  };

  describe('Rayen: is the structural census settled?', () => {
    it.each([
      ['confirmed by the server', confirmed, true],
      ['stored here with no server to send it to', storedHere, true],
      ['waiting in the queue', { ...storedHere, cause: 'retrying' }, false],
      ['merged with another device', { ...storedHere, cause: 'merged' }, false],
      ['confirmed while this computer could not keep its copy', staleConfirmation, false],
    ] as const)('%s → %s', (_, result, settled) => {
      expect(isRayenCensusWriteSettled(result)).toBe(settled);
    });

    it('a stale confirmation stops the run with its own error, before clinical enrichment', () => {
      expect(() =>
        assertRayenCensusPersistenceConfirmed({
          record: DataFactory.createMockDailyRecord(DATE),
          result: staleConfirmation,
        })
      ).toThrow('copia local sin actualizar');
    });
  });

  describe('Rayen: does a cross-day patch only wait in this computer?', () => {
    it('an accepted patch counts as applied', () => {
      expect(isHistoricalPatchOnlyQueued(confirmed)).toBe(false);
      expect(isHistoricalPatchOnlyQueued(storedHere)).toBe(false);
    });

    it('a server-confirmed patch whose local copy lagged still counts as applied', () => {
      expect(isHistoricalPatchOnlyQueued(staleConfirmation)).toBe(false);
    });

    it('a refused patch kept here waits in the queue', () => {
      expect(isHistoricalPatchOnlyQueued(heldForReview)).toBe(true);
    });

    it('a refused patch that kept nothing throws, named for a conflict when it was one', () => {
      let thrown: unknown;
      try {
        isHistoricalPatchOnlyQueued({
          date: DATE,
          savedHere: false,
          state: 'not_saved',
          reason: 'local_failed',
          concurrencyConflict: true,
          userSafeMessage: 'El día cambió en otro equipo.',
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject({
        name: 'ConcurrencyError',
        message: 'El día cambió en otro equipo.',
      });
    });
  });

  describe('Rayen: a historical occupancy correction needs the server', () => {
    it('a save stored only on this computer is not a reconciled historical census', async () => {
      const base = DataFactory.createMockDailyRecord(DATE);
      const repository = buildMockDailyRecordRepository();
      vi.mocked(repository.save).mockResolvedValue(storedHere);

      await expect(persistHistoricalOccupancyCorrection(repository, base, base)).rejects.toThrow(
        'No se confirmó la conciliación del censo histórico.'
      );
    });
  });
});

describe('rebuildClinicalEnrichmentOperations', () => {
  const patient = (bedId: string, total: number, heartRate = 70) => ({
    bedId,
    clinicalEpisodeId: 'episode-1',
    evaluationScores: { braden: { total } },
    vitalSigns: { heartRate },
  });

  const record = (bedId: string, total: number, heartRate = 70): DailyRecord =>
    asStoredDailyRecordShape({
      date: '2026-08-02',
      beds: { [bedId]: patient(bedId, total, heartRate) },
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '2026-08-02T10:00:00.000Z',
    });

  const operation: ClinicalFillPatchOperation = {
    target: {
      censusDate: '2026-08-02',
      bedId: 'R1',
      clinicalEpisodeId: 'episode-1',
    },
    patch: { 'beds.R1.evaluationScores': { braden: { total: 18 } } },
    clinicalFieldCount: 1,
  };

  describe('rebuildClinicalEnrichmentOperations', () => {
    it('rebinds an unchanged episode to its current bed', () => {
      const rebuilt = rebuildClinicalEnrichmentOperations({
        baseRecord: record('R1', 16),
        currentRecord: record('R2', 16),
        operations: [operation],
      });

      expect(rebuilt).toEqual([
        expect.objectContaining({
          target: expect.objectContaining({ bedId: 'R2', clinicalEpisodeId: 'episode-1' }),
          patch: { 'beds.R2.evaluationScores': { braden: { total: 18 } } },
        }),
      ]);
    });

    it('drops a field that already has the desired authoritative value', () => {
      expect(
        rebuildClinicalEnrichmentOperations({
          baseRecord: record('R1', 16),
          currentRecord: record('R1', 18),
          operations: [operation],
        })
      ).toEqual([]);
    });

    it('fails closed when a target field received a different concurrent value', () => {
      expect(() =>
        rebuildClinicalEnrichmentOperations({
          baseRecord: record('R1', 16),
          currentRecord: record('R1', 17),
          operations: [operation],
        })
      ).toThrow('cambió mientras se preparaba');
    });

    it('leaves out only the changed target when conflicts are reported instead of thrown', () => {
      const other: ClinicalFillPatchOperation = {
        target: { censusDate: '2026-08-02', bedId: 'R2', clinicalEpisodeId: 'episode-2' },
        patch: { 'beds.R2.vitalSigns': { heartRate: 82 } },
        clinicalFieldCount: 1,
      };
      const withSecond = (total: number): DailyRecord => {
        const day = record('R1', total);
        day.beds.R2 = asStoredDailyRecordShape<DailyRecord['beds'][string]>({
          ...patient('R2', 16),
          clinicalEpisodeId: 'episode-2',
        });
        return day;
      };
      const conflicts: string[] = [];

      const rebuilt = rebuildClinicalEnrichmentOperations({
        baseRecord: withSecond(16),
        currentRecord: withSecond(17),
        operations: [operation, other],
        onFieldConflict: (conflicted, error) =>
          conflicts.push(`${conflicted.target.clinicalEpisodeId}: ${error.message}`),
      });

      expect(rebuilt).toEqual([expect.objectContaining({ target: other.target })]);
      expect(conflicts).toEqual([
        'episode-1: Un campo clínico cambió mientras se preparaba el lote.',
      ]);
    });

    it('still fails closed when every target conflicts, even when conflicts are reported', () => {
      const onFieldConflict = vi.fn();

      expect(() =>
        rebuildClinicalEnrichmentOperations({
          baseRecord: record('R1', 16),
          currentRecord: record('R1', 17),
          operations: [operation],
          onFieldConflict,
        })
      ).toThrow('cambió mientras se preparaba');
      expect(onFieldConflict).not.toHaveBeenCalled();
    });

    it('keeps the write when the base lacks a null score leaf that the server copy stores', () => {
      const withHistory = (total: number | null | undefined): DailyRecord => {
        const day = record('R1', 16);
        const entry = {
          code: 'DOWNTON',
          encounterEventId: 1,
          ...(total === undefined ? {} : { total }),
        };
        (day.beds.R1 as unknown as { evaluationScores: unknown }).evaluationScores = {
          braden: { total: 16 },
          history: [entry],
        };
        return day;
      };

      expect(
        rebuildClinicalEnrichmentOperations({
          baseRecord: withHistory(undefined),
          currentRecord: withHistory(null),
          operations: [operation],
        })
      ).toEqual([
        expect.objectContaining({
          patch: { 'beds.R1.evaluationScores': { braden: { total: 18 } } },
        }),
      ]);
    });

    it('coalesces separate fields for the same episode during a conflict rebuild', () => {
      const vitalOperation: ClinicalFillPatchOperation = {
        target: operation.target,
        patch: { 'beds.R1.vitalSigns': { heartRate: 82 } },
        clinicalFieldCount: 1,
      };

      expect(
        rebuildClinicalEnrichmentOperations({
          baseRecord: record('R1', 16, 70),
          currentRecord: record('R2', 16, 70),
          operations: [operation, vitalOperation],
        })
      ).toEqual([
        expect.objectContaining({
          target: expect.objectContaining({ bedId: 'R2', clinicalEpisodeId: 'episode-1' }),
          clinicalFieldCount: 2,
          patch: {
            'beds.R2.evaluationScores': { braden: { total: 18 } },
            'beds.R2.vitalSigns': { heartRate: 82 },
          },
        }),
      ]);
    });
  });
});
