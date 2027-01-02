import { harmonizeEpisodeDemographicsHistory } from '@/features/census/controllers/patientDemographicsEpisodeSyncController';
import { formatPatientDisplayName } from '@/features/census/domain/patientNameDisplayUtils';
import { summarizePatientUpdates } from '@/features/rayen-import/components/rayenImportUpdatePresentation';
import type {
  ConflictEntry,
  DischargeEntry,
} from '@/features/rayen-import/contracts/censusImportDiff';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { createEmptyCensusImportDiff } from '@/features/rayen-import/domain/censusImportDiffFactory';
import { matchesDischargeSubject } from '@/features/rayen-import/domain/dischargeSubjectIdentity';
import { pushUniqueConflict } from '@/features/rayen-import/domain/egresoReportConflicts';
import { selectEligibleEgresoRows } from '@/features/rayen-import/domain/egresoReportEligibility';
import { historicalEncounterFromLocal } from '@/features/rayen-import/domain/historicalEncounterFromLocal';
import { applyReviewedPatientChanges } from '@/features/rayen-import/domain/patientSyncPolicy';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { resolveReleasedBedPlacements } from '@/features/rayen-import/domain/resolveReleasedBedPlacements';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { bedManagementReducer } from '@/hooks/useBedManagementReducer';
import { PatientDataSchema } from '@/schemas/zod/patient';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { applyPatches } from '@/utils/patchUtils';
import { describe, expect, it, vi } from 'vitest';

describe('egressHistoryDocumentIdentity', () => {
  const patient = (rut: string): PatientData => ({
    ...rayenToPatientData(
      {
        encounterId: 'SYNTHETIC',
        run: rut,
        firstGivenName: 'SINTETICO',
        firstFamilyName: 'PRUEBA',
        birthDate: '1980-01-01',
        service: 'Área Médico Quirúrgica Indiferenciada',
        room: 'H5',
        bed: 'C1',
        admissionDatetime: '2026-07-08T10:00:00-06:00',
      },
      new Date('2026-07-08T20:00:00Z')
    ).patient,
    clinicalEpisodeId: undefined,
  });
  const discharge = (rut: string): DischargeEntry => ({
    bedId: 'H5C1',
    rut,
    patientName: 'SINTETICO REPORTE',
    kind: 'alta',
    status: 'Vivo',
    reason: 'administrative-discharge',
  });

  describe.each([
    ['different documents', 'P123456785', '12.345.678-5', false],
    ['same RUT', '123456785', '12.345.678-5', true],
    ['same passport', 'P123456785', 'p123456785', true],
  ] as const)('%s without episode', (_label, stored, reported, same) => {
    it('discharge guard requires the same document and admission stamp', () => {
      const occupant = patient(stored);
      expect(
        matchesDischargeSubject(occupant, {
          ...discharge(reported),
          expectedOccupant: {
            rut: reported,
            admissionDate: occupant.admissionDate,
            admissionTime: occupant.admissionTime,
          },
        })
      ).toBe(same);
    });
    it('crib update preserves manual decisions only for the same document', () => {
      const old = {
        ...patient(stored),
        specialty: 'Medicina',
        diagnosisManualOverride: true,
        pathology: 'DIAGNOSTICO MANUAL SINTETICO',
      };
      const incoming = {
        ...patient(reported),
        specialty: 'Pediatria',
        pathology: 'DIAGNOSTICO NUEVO SINTETICO',
      };
      const parent = { ...patient('11.111.111-1'), clinicalCrib: old };
      const result = applyReviewedPatientChanges(parent, parent, [
        { field: 'clinicalCrib', from: old, to: incoming },
      ]);
      expect(result.clinicalCrib?.specialty).toBe(same ? old.specialty : incoming.specialty);
      expect(result.clinicalCrib?.pathology).toBe(same ? old.pathology : incoming.pathology);
      expect(result.clinicalCrib?.diagnosisManualOverride).toBe(same ? true : undefined);
    });
    it('released placement cancels only the discharged document', () => {
      const conflict: ConflictEntry = {
        code: 'occupied-local-bed',
        bedId: 'H5C1',
        reason: 'CAMA SINTETICA OCUPADA',
        blockedAdmission: { bedId: 'H5C1', patient: patient(stored), isCma: false },
      };
      const result = resolveReleasedBedPlacements([], [], [discharge(reported)], [conflict]);
      expect(result.conflicts).toEqual(same ? [] : [conflict]);
      expect(result.admissions).toEqual([]);
      expect(result.moves).toEqual([]);
    });
    it('conflict deduplication keeps distinct documents', () => {
      const first: ConflictEntry = {
        bedId: 'H5C1',
        rut: stored,
        patientName: 'SINTETICO',
        reason: 'REVISION SINTETICA',
      };
      const second = { ...first, rut: reported };
      const conflicts = [first];
      pushUniqueConflict(conflicts, second);
      expect(conflicts).toEqual(same ? [first] : [first, second]);
    });
    it.each(['bed', 'crib'] as const)(
      'unverified report does not attribute another document to the %s occupant',
      location => {
        const occupant = { ...patient(stored), patientName: 'OCUPANTE SINTETICO' };
        const record: DailyRecord = {
          date: '2026-07-08',
          beds: {
            H5C1:
              location === 'bed'
                ? occupant
                : { ...patient('11.111.111-1'), clinicalCrib: occupant },
          },
          discharges: [],
          transfers: [],
          cma: [],
          lastUpdated: '',
          activeExtraBeds: [],
        };
        const result = selectEligibleEgresoRows(
          createEmptyCensusImportDiff(true),
          [
            {
              run: reported,
              patientName: 'REPORTE SINTETICO',
              bedLabel: 'H5C1',
              fechaEgreso: 'INVALID',
              exactEpisodeVerification: 'unverified',
              servicio: '',
              edad: '',
              destino: '',
              motivo: '',
            },
          ],
          record
        );
        expect(result.diff.conflicts[0]?.patientName).toBe(
          same ? occupant.patientName : 'REPORTE SINTETICO'
        );
        expect(result.rows).toEqual([]);
        expect(result.diff.discharges).toEqual([]);
      }
    );
  });
});

describe('eloisaNamePartsSource', () => {
  const REFERENCE = new Date('2026-11-08T12:00:00-05:00');
  const FULL_NAME = 'Ana María Josefa Luisa Rosa Elena Pérez Soto';
  const SHORT_NAME = 'Ana María Josefa Pérez Soto';

  // Synthetic patient: six given names and two single-word surnames, the owner's example shape.
  const encounter = (overrides: Partial<RayenEncounter> = {}): RayenEncounter => ({
    encounterId: 'E-900',
    run: '111111111',
    firstGivenName: 'Ana',
    nextGivenNames: 'María Josefa Luisa Rosa Elena',
    firstFamilyName: 'Pérez',
    secondFamilyName: 'Soto',
    birthDate: '1980-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H1',
    bed: 'C2',
    admissionDatetime: '2026-11-07T10:00:00-05:00',
    diagnosis: 'Neumonía',
    ...overrides,
  });

  const snapshotOf = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
    capturedAt: '2026-11-08T20:00:00-05:00',
    facilityId: 1342,
    encounters,
    isComplete: false,
  });

  const recordWith = (beds: Record<string, PatientData>): DailyRecord => ({
    date: '2026-11-08',
    beds,
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  });

  /** The same patient as stored before this change: a real split saved without its source. */
  const legacySyncedPatient = (): { bedId: string; patient: PatientData } => {
    const mapped = rayenToPatientData(encounter(), REFERENCE);
    const { namePartsSource: _source, ...patient } = mapped.patient;
    return { bedId: mapped.bedId ?? '', patient };
  };

  describe('Eloísa name parts source', () => {
    it('marks a synced patient and shows only its first three given names', () => {
      const { patient } = rayenToPatientData(encounter(), REFERENCE);

      expect(patient.patientName).toBe(FULL_NAME);
      expect(patient.namePartsSource).toBe('eloisa');
      expect(formatPatientDisplayName(patient)).toBe(SHORT_NAME);
      // The marker survives the record schema used by Firestore reads and the local cache.
      expect(PatientDataSchema.parse(patient).namePartsSource).toBe('eloisa');
      expect(PatientDataSchema.parse({ ...patient, namePartsSource: null }).namePartsSource).toBe(
        undefined
      );
    });

    it('keeps the whole name for a legacy patient without the marker', () => {
      expect(formatPatientDisplayName(legacySyncedPatient().patient)).toBe(FULL_NAME);
    });

    it('does not credit Eloísa with a split it did not provide', () => {
      // The extension falls back to the whole name as given names when the header is missing.
      const fallback = rayenToPatientData(
        encounter({
          firstGivenName: FULL_NAME,
          nextGivenNames: '',
          firstFamilyName: '',
          secondFamilyName: '',
        }),
        REFERENCE
      ).patient;
      expect(fallback.namePartsSource).toBeUndefined();

      // An encounter rebuilt from an HHR record keeps that record's source.
      const legacy = legacySyncedPatient().patient;
      expect(
        rayenToPatientData(historicalEncounterFromLocal(legacy), REFERENCE).patient.namePartsSource
      ).toBeUndefined();
      expect(
        rayenToPatientData(
          historicalEncounterFromLocal({ ...legacy, namePartsSource: 'eloisa' }),
          REFERENCE
        ).patient.namePartsSource
      ).toBe('eloisa');
    });

    it('adds the marker to an existing patient on re-sync as a silent update only', () => {
      const { bedId, patient } = legacySyncedPatient();
      const existing: PatientData = {
        ...patient,
        status: 'Grave' as PatientData['status'],
        pathology: 'Diagnóstico manual',
        diagnosisManualOverride: true,
        handoffNote: 'Nota de enfermería',
        cudyr: {
          ...DataFactory.createMockPatient(bedId).cudyr,
          dependency: 3,
        } as PatientData['cudyr'],
      };
      const current = recordWith({ [bedId]: existing });

      const diff = reconcileCensus(current, snapshotOf([encounter()]), { reference: REFERENCE });

      expect(diff.admissions).toHaveLength(0);
      expect(diff.moves).toHaveLength(0);
      expect(diff.discharges).toHaveLength(0);
      expect(diff.conflicts).toHaveLength(0);
      expect(diff.updates).toHaveLength(1);
      expect(diff.updates[0].changes).toEqual([
        { field: 'namePartsSource', from: undefined, to: 'eloisa' },
      ]);
      expect(summarizePatientUpdates(diff.updates)).toEqual({ count: 1, cribPlacements: [] });

      let n = 0;
      const result = applyCensusImportDiff(current, diff, {
        idFactory: () => `id-${++n}`,
        now: REFERENCE,
        actor: 'Enfermera de prueba',
        syncRunId: 'run-1',
      });
      expect(result.applied).toEqual({ admissions: 0, updates: 1, moves: 0, discharges: 0 });
      expect(result.record.beds[bedId]).toEqual({ ...existing, namePartsSource: 'eloisa' });
      expect(formatPatientDisplayName(result.record.beds[bedId])).toBe(SHORT_NAME);

      // Once marked, the next sync finds nothing to update.
      const next = reconcileCensus(result.record, snapshotOf([encounter()]), {
        reference: REFERENCE,
      });
      expect(next.updates).toHaveLength(0);
    });

    it('clears the marker when a person edits the name in HHR', () => {
      const { patient } = rayenToPatientData(encounter(), REFERENCE);
      const record = DataFactory.createMockDailyRecord('2026-11-08', {
        beds: {
          R1: { ...patient, bedId: 'R1' },
          R2: {
            ...DataFactory.createMockPatient('R2'),
            clinicalCrib: { ...patient, bedId: 'R2', bedMode: 'Cuna' },
          },
        },
      });

      const edited = bedManagementReducer(record, {
        type: 'UPDATE_PATIENT_MULTIPLE',
        bedId: 'R1',
        fields: { firstName: 'Ana María', patientName: 'Ana María Pérez Soto' },
      });
      expect(edited).toHaveProperty(['beds.R1.namePartsSource'], undefined);
      expect(applyPatches(record, edited!).beds.R1.namePartsSource).toBeUndefined();

      const cribEdited = bedManagementReducer(record, {
        type: 'UPDATE_CLINICAL_CRIB',
        bedId: 'R2',
        field: 'lastName',
        value: 'Tuki',
      });
      expect(cribEdited).toHaveProperty(['beds.R2.clinicalCrib.namePartsSource'], undefined);

      const cribModal = bedManagementReducer(record, {
        type: 'UPDATE_CLINICAL_CRIB_MULTIPLE',
        bedId: 'R2',
        fields: { secondLastName: 'Hey' },
      });
      expect(cribModal).toHaveProperty(['beds.R2.clinicalCrib.namePartsSource'], undefined);

      // The demographics form resends unchanged names: that is not a name edit.
      const resaved = bedManagementReducer(record, {
        type: 'UPDATE_PATIENT_MULTIPLE',
        bedId: 'R1',
        fields: {
          firstName: patient.firstName,
          lastName: patient.lastName,
          secondLastName: patient.secondLastName,
          patientName: patient.patientName,
          rut: '22.222.222-2',
        },
      });
      expect(resaved).not.toHaveProperty(['beds.R1.namePartsSource']);
    });

    it('clears the marker on earlier episode days that receive the edited name', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-08T18:00:00.000Z'));
      try {
        const { patient } = rayenToPatientData(encounter(), REFERENCE);
        const sourcePatient = { ...patient, bedId: 'R1', firstSeenDate: '2026-11-07' };
        const updatePartial = vi.fn().mockResolvedValue({
          date: '2026-11-07',
          state: 'confirmed',
          localCopy: 'current',
          savedHere: true,
        });

        await harmonizeEpisodeDemographicsHistory({
          currentDate: '2026-11-08',
          sourcePatient,
          updatedFields: { firstName: 'Ana María', patientName: 'Ana María Pérez Soto' },
          dailyRecordReadRepository: {
            getAvailableDates: vi.fn().mockResolvedValue([]),
            getForDate: vi
              .fn()
              .mockResolvedValue(
                DataFactory.createMockDailyRecord('2026-11-07', { beds: { R1: sourcePatient } })
              ),
          },
          dailyRecordWriteRepository: { updatePartial },
        });

        expect(updatePartial).toHaveBeenCalledTimes(1);
        const [date, patch] = updatePartial.mock.calls[0];
        expect(date).toBe('2026-11-07');
        expect(Object.keys(patch).sort()).toEqual([
          'beds.R1.firstName',
          'beds.R1.namePartsSource',
          'beds.R1.patientName',
        ]);
        expect(patch['beds.R1.namePartsSource']).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    describe('newborn names kept from HHR', () => {
      const mother = encounter({ encounterId: 'MOTHER', run: '100001314', room: 'H5', bed: 'C1' });
      // No RUN yet: the sync keeps the name typed in HHR for the same episode.
      const child = (placement: Partial<RayenEncounter>): RayenEncounter =>
        encounter({
          encounterId: 'NEWBORN',
          run: '',
          firstGivenName: 'RN de Ana',
          nextGivenNames: '',
          birthDate: '2026-11-08',
          admissionDatetime: '2026-11-08T03:00:00-05:00',
          ...placement,
        });
      const inCrib = child({ room: 'Cunas', bed: 'CH5C1', clinicalCribParentBedId: 'H5C1' });
      const inOwnBed = child({ room: 'Neo 1', bed: 'NEO1' });
      // A manual name that the read-time guess would split the same way.
      const typedInHhr = (patient: PatientData): PatientData => {
        const { namePartsSource: _source, ...local } = patient;
        return {
          ...local,
          patientName: FULL_NAME,
          firstName: 'Ana María Josefa Luisa Rosa Elena',
          lastName: 'Pérez',
          secondLastName: 'Soto',
          identityStatus: 'provisional',
        };
      };
      const sync = (current: DailyRecord, encounters: RayenEncounter[]): DailyRecord =>
        applyCensusImportDiff(
          current,
          reconcileCensus(current, snapshotOf(encounters), { reference: REFERENCE }),
          { idFactory: () => 'id', now: REFERENCE, syncRunId: 'newborn-run' }
        ).record;

      it('keeps an independent bed newborn name without crediting it to Eloísa', () => {
        const mapped = rayenToPatientData(inOwnBed, REFERENCE);
        const bedId = mapped.bedId ?? '';
        const synced = sync(recordWith({ [bedId]: typedInHhr(mapped.patient) }), [inOwnBed]).beds[
          bedId
        ];

        expect(synced.patientName).toBe(FULL_NAME);
        expect(synced.namePartsSource).toBeUndefined();
        expect(formatPatientDisplayName(synced)).toBe(FULL_NAME);

        const marked = { ...typedInHhr(mapped.patient), namePartsSource: 'eloisa' as const };
        expect(sync(recordWith({ [bedId]: marked }), [inOwnBed]).beds[bedId].namePartsSource).toBe(
          'eloisa'
        );
      });

      // Without a RUN the placement step keeps the local name; a passport reaches the crib step.
      it.each([
        ['without a RUN', inCrib],
        ['with a passport', { ...inCrib, run: 'AB123456' }],
      ])(
        'keeps a crib newborn name typed in HHR %s without crediting it to Eloísa',
        (_, source) => {
          const parent = rayenToPatientData(mother, REFERENCE).patient;
          const crib = typedInHhr(rayenToPatientData(source, REFERENCE).patient);
          const synced = sync(recordWith({ H5C1: { ...parent, clinicalCrib: crib } }), [
            mother,
            source,
          ]).beds.H5C1.clinicalCrib!;

          expect(synced.patientName).toBe(FULL_NAME);
          expect(synced.namePartsSource).toBeUndefined();
          expect(formatPatientDisplayName(synced)).toBe(FULL_NAME);

          const marked = { ...crib, namePartsSource: 'eloisa' as const };
          expect(
            sync(recordWith({ H5C1: { ...parent, clinicalCrib: marked } }), [mother, source]).beds
              .H5C1.clinicalCrib?.namePartsSource
          ).toBe('eloisa');
        }
      );
    });
  });
});
