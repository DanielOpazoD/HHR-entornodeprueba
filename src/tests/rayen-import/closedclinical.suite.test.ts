import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import type { ApplyResult } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyCmaAdmissionResolutions } from '@/features/rayen-import/domain/cmaAdmissionReview';
import { collectNursingStaffingProposal } from '@/features/rayen-import/domain/collectNursingStaffingProposal';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import {
  applyConfirmedRayenImport,
  RayenStructuralPlanChangedError,
} from '@/features/rayen-import/workflow/confirmRayenImport';
import { resolveConfirmedRayenCensusHandoff } from '@/features/rayen-import/domain/rayenCensusPersistenceGuard';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type { DailyRecordWriteResult } from '@/services/repositories/contracts/dailyRecordResults';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { Specialty } from '@/types/domain/patientClassification';
import { describe, expect, it, vi } from 'vitest';

describe('closedClinicalCribPlacement', () => {
  const REFERENCE = new Date('2026-07-08T12:00:00-06:00');

  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'MOTHER',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1980-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Control',
    ...overrides,
  });

  const newborn = (): RayenEncounter =>
    encounter({
      encounterId: 'NEWBORN',
      run: '222222222',
      firstGivenName: 'Bebe',
      birthDate: '2026-07-08',
      room: 'Cunas',
      bed: 'CH5C1',
      clinicalCribParentBedId: 'H5C1',
      hasMedicalDischarge: true,
    });

  const seed = (source: RayenEncounter) => rayenToPatientData(source, REFERENCE).patient;
  const clinicalCribSeed = (source: RayenEncounter) => ({
    ...seed(source),
    specialty: Specialty.PEDIATRIA,
  });

  const snapshotOf = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-07-08T20:00:00-06:00',
    facilityId: 1342,
    encounters,
  });

  const emptyRecord = (): DailyRecord => ({
    date: '2026-07-08',
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  const apply = (current: DailyRecord, encounters: RayenEncounter[]) => {
    const diff = reconcileCensus(current, snapshotOf(encounters), { reference: REFERENCE });
    const applied = applyCensusImportDiff(current, diff, {
      idFactory: () => 'movement-id',
      now: REFERENCE,
      syncRunId: 'closed-crib-placement',
    });
    return { diff, applied };
  };

  describe('closed clinical crib placement', () => {
    it('keeps a pending unchanged crib without emitting an empty update', () => {
      const mother = encounter();
      const child = newborn();
      const current: DailyRecord = {
        ...emptyRecord(),
        beds: { H5C1: { ...seed(mother), clinicalCrib: clinicalCribSeed(child) } },
      };

      const diff = reconcileCensus(current, snapshotOf([mother, child]), { reference: REFERENCE });

      expect(diff.pendingAdministrativeDischarges).toEqual([
        expect.objectContaining({ encounterId: 'NEWBORN', bedId: 'H5C1' }),
      ]);
      expect(diff.updates).toHaveLength(0);
      expect(diff.summary.updates).toBe(0);
    });

    it('attaches a clinically closed newborn to a mother admitted into an empty bed', () => {
      const mother = encounter();
      const child = { ...newborn(), firstGivenName: 'RN de Ana' };
      const { diff, applied } = apply(emptyRecord(), [mother, child]);

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.admissions).toEqual([
        expect.objectContaining({
          bedId: 'H5C1',
          patient: expect.objectContaining({
            clinicalEpisodeId: 'MOTHER',
            clinicalCrib: expect.objectContaining({ clinicalEpisodeId: 'NEWBORN' }),
          }),
        }),
      ]);
      expect(diff.pendingAdministrativeDischarges).toEqual([
        expect.objectContaining({ encounterId: 'NEWBORN', bedId: 'H5C1' }),
      ]);
      expect(applied.record.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
      });
    });

    it('moves a clinically closed newborn with its mother into an empty destination bed', () => {
      const priorMother = encounter({ room: 'H4' });
      const movedMother = encounter();
      const child = newborn();
      const current: DailyRecord = {
        ...emptyRecord(),
        beds: {
          H4C1: {
            ...seed(priorMother),
            clinicalCrib: clinicalCribSeed({ ...child, room: 'Cunas', bed: 'CH4C1' }),
          },
        },
      };
      const { diff, applied } = apply(current, [movedMother, child]);

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.moves).toEqual([expect.objectContaining({ fromBedId: 'H4C1', toBedId: 'H5C1' })]);
      expect(applied.record.beds.H4C1).toEqual(createEmptyPatient('H4C1'));
      expect(applied.record.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
      });
    });

    it('infers the destination for a location-less closed newborn when its mother moves', () => {
      const priorMother = encounter({ room: 'H4' });
      const movedMother = encounter();
      const locatedChild = newborn();
      const locationlessChild = {
        ...locatedChild,
        room: undefined,
        bed: undefined,
        clinicalCribParentBedId: undefined,
      };
      const current: DailyRecord = {
        ...emptyRecord(),
        beds: { H4C1: { ...seed(priorMother), clinicalCrib: clinicalCribSeed(locatedChild) } },
      };
      const { diff, applied } = apply(current, [movedMother, locationlessChild]);

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.pendingAdministrativeDischarges).toEqual([
        expect.objectContaining({ encounterId: 'NEWBORN', bedId: 'H5C1' }),
      ]);
      expect(applied.record.beds.H4C1).toEqual(createEmptyPatient('H4C1'));
      expect(applied.record.beds.H5C1.clinicalCrib).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
      });
    });
  });
});

describe('cmaAdmissionConfirmation', () => {
  const diffWithCmaAdmission = {
    admissions: [{ bedId: 'R1', isCma: true, patient: { patientName: 'Paciente CMA' } }],
  } as CensusImportDiff;

  describe('CMA admission confirmation guard', () => {
    it('rejects a CMA-source admission without an explicit decision', () => {
      expect(() => applyCmaAdmissionResolutions(diffWithCmaAdmission, [])).toThrow(
        'requiere decidir'
      );
    });

    it('keeps a CMA-source admission selected for incorporation', () => {
      const result = applyCmaAdmissionResolutions(diffWithCmaAdmission, [
        { admissionKey: '[null,"R1",null,null,"Paciente CMA"]', disposition: 'admit' },
      ]);

      expect(result.admissions).toHaveLength(1);
    });

    it('removes a deferred CMA-source admission from this import only', () => {
      const result = applyCmaAdmissionResolutions(diffWithCmaAdmission, [
        { admissionKey: '[null,"R1",null,null,"Paciente CMA"]', disposition: 'defer' },
      ]);

      expect(result.admissions).toEqual([]);
      expect(result.summary.admissions).toBe(0);
    });

    it('removes historical corrections tied to a deferred CMA admission', () => {
      const diff = {
        ...diffWithCmaAdmission,
        admissions: [
          {
            ...diffWithCmaAdmission.admissions[0],
            patient: {
              ...diffWithCmaAdmission.admissions[0].patient,
              clinicalEpisodeId: 'EP-CMA-1',
            },
          },
        ],
        previousDayAdmissionCandidates: [
          {
            ...diffWithCmaAdmission.admissions[0],
            patient: {
              ...diffWithCmaAdmission.admissions[0].patient,
              clinicalEpisodeId: 'EP-CMA-1',
            },
          },
        ],
        previousDayEdits: [
          {
            day: '2026-08-22',
            reason: 'admission-night-shift-correction' as const,
            patientNames: ['Paciente CMA'],
            recordExists: true,
            withinEditingWindow: true,
            isSigned: false,
            admissionSubjects: [
              { kind: 'principal' as const, bedId: 'R0', clinicalEpisodeId: 'EP-CMA-1' },
            ],
          },
        ],
      } as CensusImportDiff;

      const result = applyCmaAdmissionResolutions(diff, [
        { admissionKey: '[null,"R1","EP-CMA-1",null,"Paciente CMA"]', disposition: 'defer' },
      ]);

      expect(result.previousDayAdmissionCandidates).toEqual([]);
      expect(result.previousDayEdits).toEqual([]);
    });
  });
});

describe('cmaAdmissionReplan', () => {
  const record = (lastUpdated: string): DailyRecord =>
    ({
      date: '2026-07-16',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated,
    }) as DailyRecord;

  const diffWithCmaAdmission = (bedId: string, encounterId: string): CensusImportDiff => ({
    admissions: [
      {
        bedId,
        isCma: true,
        patient: { patientName: 'Paciente CMA', clinicalEpisodeId: encounterId } as never,
        source: { encounterId } as never,
      },
    ],
    updates: [],
    moves: [],
    discharges: [],
    pendingAdministrativeDischarges: [],
    conflicts: [],
    unchangedCount: 0,
    summary: {
      admissions: 1,
      updates: 0,
      moves: 0,
      discharges: 0,
      pendingAdministrativeDischarges: 0,
      conflicts: 0,
      unchanged: 0,
    },
  });

  describe('CMA admission retry review', () => {
    it('returns a new CMA admission plan to review instead of applying stale decisions', async () => {
      const conflict = new Error('Remote is newer');
      conflict.name = 'ConcurrencyError';
      const initialDiff = diffWithCmaAdmission('R1', 'CMA-1');
      const replannedDiff = diffWithCmaAdmission('R2', 'CMA-2');
      const stale = record('stale');
      const fresh = record('fresh');

      const caught = await applyConfirmedRayenImport({
        applyPreviousDays: false,
        cmaAdmissionResolutions: [
          {
            admissionKey: '["CMA-1","R1","CMA-1",null,"Paciente CMA"]',
            disposition: 'admit',
          },
        ],
        base: stale,
        diff: initialDiff,
        dailyRecord: {} as DailyRecordRepositoryPort,
        isAdmin: false,
        ensureRun: vi.fn(),
        applyDiff: vi.fn().mockRejectedValueOnce(conflict),
        getFreshRecord: vi.fn().mockResolvedValue(fresh),
        replanDiff: vi.fn().mockResolvedValue(replannedDiff),
        createId: () => 'id',
      }).catch(error => error as unknown);

      expect(caught).toBeInstanceOf(RayenStructuralPlanChangedError);
      expect(caught).toMatchObject({ freshRecord: fresh, replannedDiff });
    });
  });
});

describe('collectNursingStaffingProposal', () => {
  const record = {
    date: '2026-08-08',
    beds: {
      H1C1: {
        ...createEmptyPatient('H1C1'),
        patientName: 'Paciente Uno',
        clinicalEpisodeId: 'enc-1',
      },
      H1C2: {
        ...createEmptyPatient('H1C2'),
        patientName: 'Paciente Dos',
        clinicalEpisodeId: 'enc-2',
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    lastUpdated: '2026-08-08T08:00:00.000Z',
  } as DailyRecord;

  describe('collectNursingStaffingProposal', () => {
    it('builds staffing from its own history-only read', async () => {
      const fetchHistory = vi.fn(async (encounterId: string) => ({
        nursingActivity: [
          {
            author: 'Ana Enfermera',
            role: 'Enfermera',
            recordedAt: '2026-08-08T10:30:00',
            source: 'vital-signs' as const,
          },
        ],
        encounterId,
      }));

      const proposal = await collectNursingStaffingProposal(record, {
        fetchHistory,
        nurseCatalog: ['Ana Enfermera'],
      });

      expect(fetchHistory).toHaveBeenCalledTimes(2);
      expect(proposal.day.names).toEqual(['Ana Enfermera']);
    });

    it('fails when every patient history source failed', async () => {
      await expect(
        collectNursingStaffingProposal(record, {
          fetchHistory: async () => ({ nursingActivity: [], error: 'sin respuesta' }),
        })
      ).rejects.toThrow(/actividad firmada/i);
    });

    it('rejects a partial roster when any attempted history source fails', async () => {
      const fetchHistory = vi.fn(async (encounterId: string) =>
        encounterId === 'enc-1'
          ? { nursingActivity: [], error: 'sin respuesta' }
          : { nursingActivity: [] }
      );

      await expect(collectNursingStaffingProposal(record, { fetchHistory })).rejects.toThrow(
        /parte de la actividad firmada/i
      );
      expect(fetchHistory).toHaveBeenCalledTimes(2);
    });

    it('rejects the roster before reading histories when an occupied patient has no episode', async () => {
      const fetchHistory = vi.fn(async () => ({ nursingActivity: [] }));
      const incompleteRecord = {
        ...record,
        beds: {
          ...record.beds,
          H2C1: {
            ...createEmptyPatient('H2C1'),
            patientName: 'Paciente sin episodio',
          },
        },
      } as DailyRecord;

      await expect(
        collectNursingStaffingProposal(incompleteRecord, { fetchHistory })
      ).rejects.toThrow(/episodio clínico de algunos pacientes/i);
      expect(fetchHistory).not.toHaveBeenCalled();
    });
  });
});

describe('confirmRayenImportConflictRecovery', () => {
  const record = (lastUpdated: string): DailyRecord =>
    ({
      date: '2026-07-16',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated,
    }) as DailyRecord;

  describe('applyConfirmedRayenImport · recuperación de conflictos envueltos', () => {
    it('reintenta también un conflicto que llega solo con el mensaje canónico de concurrencia', async () => {
      // El repositorio puede envolver el CAS rechazado en un Error genérico; el
      // mensaje canónico basta para replanificar en vez de matar la corrida.
      const stale = record('stale');
      const fresh = record('fresh');
      const initialDiff = {} as CensusImportDiff;
      const expected = { record: fresh, applied: {}, skipped: [] } as unknown as ApplyResult;
      const conflict = new Error(
        'El registro ha sido modificado por otro usuario. Por favor recarga la página.'
      );
      const applyDiff = vi.fn().mockRejectedValueOnce(conflict).mockResolvedValueOnce(expected);
      const onRetry = vi.fn();

      await expect(
        applyConfirmedRayenImport({
          applyPreviousDays: false,
          base: stale,
          diff: initialDiff,
          dailyRecord: {} as DailyRecordRepositoryPort,
          isAdmin: false,
          ensureRun: vi.fn(),
          applyDiff,
          getFreshRecord: vi.fn().mockResolvedValue(fresh),
          replanDiff: vi.fn().mockResolvedValue(initialDiff),
          createId: () => 'id',
          onRetry,
        })
      ).resolves.toMatchObject({ appliedDiff: initialDiff });
      expect(onRetry).toHaveBeenCalledTimes(1);
      expect(applyDiff).toHaveBeenCalledTimes(2);
    });

    it('reintenta cuando el sello de la corrida no quedó en el servidor (otra pestaña se adelantó) y, si se agota, archiva un conflicto', async () => {
      // Visto en vivo (02-09): el guard lanzaba un Error genérico y la corrida
      // moría como apply_failed con 0 reintentos.
      const stale = record('stale');
      const fresh = record('fresh');
      const initialDiff = {} as CensusImportDiff;
      const expected = { record: fresh, applied: {}, skipped: [] } as unknown as ApplyResult;
      // El error sale del guard REAL: el servidor devolvió el censo sellado por una
      // corrida más antigua (run-old, 09:00) tras aceptar el guardado de run-1 (10:00).
      const staleStampedRecord = {
        ...record('fresh'),
        rayenSync: {
          at: '2026-07-16T09:00:00.000Z',
          by: 'Otra pestaña',
          runId: 'run-old',
          status: 'applied',
        },
        rayenSyncHistory: [
          {
            id: 'run-old',
            sourceDate: '2026-07-16',
            startedAt: '2026-07-16T09:00:00.000Z',
            completedAt: '2026-07-16T09:00:05.000Z',
            by: 'Otra pestaña',
            status: 'applied',
          },
        ],
      } as DailyRecord;
      const cleanResult = {
        date: '2026-07-16',
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
      } as DailyRecordWriteResult;
      const overtaken = () => {
        try {
          resolveConfirmedRayenCensusHandoff(
            { record: staleStampedRecord, result: cleanResult },
            { date: '2026-07-16', runId: 'run-1', startedAt: '2026-07-16T10:00:00.000Z' }
          );
        } catch (error) {
          return error as Error;
        }
        throw new Error('el guard debía rechazar el sello de otra corrida');
      };
      const base = {
        applyPreviousDays: false,
        base: stale,
        diff: initialDiff,
        dailyRecord: {} as DailyRecordRepositoryPort,
        isAdmin: false,
        ensureRun: vi.fn(),
        getFreshRecord: vi.fn().mockResolvedValue(fresh),
        replanDiff: vi.fn().mockResolvedValue(initialDiff),
        createId: () => 'id',
      };

      const recovering = vi.fn().mockRejectedValueOnce(overtaken()).mockResolvedValueOnce(expected);
      await expect(
        applyConfirmedRayenImport({ ...base, applyDiff: recovering })
      ).resolves.toMatchObject({ appliedDiff: initialDiff });
      expect(recovering).toHaveBeenCalledTimes(2);

      const alwaysOvertaken = vi.fn().mockImplementation(async () => {
        throw overtaken();
      });
      await expect(
        applyConfirmedRayenImport({ ...base, applyDiff: alwaysOvertaken })
      ).rejects.toMatchObject({
        name: 'ConcurrencyError',
        cause: { name: 'ConcurrencyError', message: expect.stringMatching(/otra escritura/i) },
      });
      expect(alwaysOvertaken).toHaveBeenCalledTimes(3);
    });
  });
});
