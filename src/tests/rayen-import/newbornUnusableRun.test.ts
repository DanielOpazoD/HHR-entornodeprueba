import { describe, expect, it } from 'vitest';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { Specialty } from '@/types/domain/patientClassification';

// Saturday in Rapa Nui: the RN was born a few hours earlier, before any Registro Civil RUN.
const REFERENCE = new Date('2026-11-07T08:30:00-06:00');

const mother = (): RayenEncounter => ({
  encounterId: 'MOTHER',
  run: '100001314',
  firstGivenName: 'Ana',
  firstFamilyName: 'Perez',
  birthDate: '1990-01-01',
  service: 'Área Médico Quirúrgica Indiferenciada',
  room: 'H5',
  bed: 'C1',
  admissionDatetime: '2026-11-05T10:00:00-06:00',
  diagnosis: 'Puerperio',
});

const newborn = (run: string, birthDate = '2026-11-07'): RayenEncounter => ({
  ...mother(),
  encounterId: 'NEWBORN',
  run,
  firstGivenName: 'RN de Ana',
  birthDate,
  room: 'Cunas',
  bed: 'CH5C1',
  clinicalCribParentBedId: 'H5C1',
  admissionDatetime: '2026-11-07T00:03:00-06:00',
  diagnosis: 'Recién nacido',
});

const record = (beds: Record<string, PatientData>): DailyRecord => ({
  date: '2026-11-07',
  beds,
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: '',
  activeExtraBeds: [],
});

const snapshotOf = (encounters: RayenEncounter[]): RayenCensusSnapshot => ({
  capturedAt: '2026-11-07T08:30:00-06:00',
  facilityId: 1342,
  encounters,
});

const seed = (encounter: RayenEncounter): PatientData =>
  rayenToPatientData(encounter, REFERENCE).patient;

const syncedCrib = (current: DailyRecord, encounters: RayenEncounter[]): PatientData | undefined =>
  applyCensusImportDiff(
    current,
    reconcileCensus(current, snapshotOf(encounters), { reference: REFERENCE }),
    {
      idFactory: () => 'id',
      now: REFERENCE,
      syncRunId: 'newborn-run',
    }
  ).record.beds.H5C1?.clinicalCrib;

describe('newborn numbers that cannot be its own RUN', () => {
  it('leaves a delivery-receipt folio out of a newborn admitted at birth', () => {
    const crib = syncedCrib(record({ H5C1: seed(mother()) }), [mother(), newborn('7906953')]);

    expect(crib?.clinicalEpisodeId).toBe('NEWBORN');
    expect(crib?.rut).toBe('');
    expect(crib?.identityStatus).toBe('provisional');
  });

  it('clears a folio a previous sync stored as the newborn RUT', () => {
    const stored = {
      ...seed(newborn('7906953')),
      rut: '790.695-3',
      specialty: Specialty.PEDIATRIA,
    };
    const crib = syncedCrib(record({ H5C1: { ...seed(mother()), clinicalCrib: stored } }), [
      mother(),
      newborn('7906953'),
    ]);

    expect(crib?.rut).toBe('');
    expect(crib?.identityStatus).toBe('provisional');
  });

  it('keeps a passport and a RUN that passes the check', () => {
    expect(
      syncedCrib(record({ H5C1: seed(mother()) }), [mother(), newborn('AB1234567')])?.rut
    ).toBe('AB1234567');
    expect(
      syncedCrib(record({ H5C1: seed(mother()) }), [mother(), newborn('222222222')])?.rut
    ).toBe('22.222.222-2');
  });

  // #1508 and #1530: a newborn whose source document has a letter in the middle stays provisional
  // without it, until the owner decides otherwise. That document may be its mother's passport.
  it.each(['12A3456785', '1234567A'])(
    'leaves the newborn provisional without the source document %j',
    passport => {
      const ownCrib = syncedCrib(record({ H5C1: seed(mother()) }), [mother(), newborn(passport)]);
      const passportMother = { ...mother(), run: passport };
      const motherPassportCrib = syncedCrib(record({ H5C1: seed(passportMother) }), [
        passportMother,
        newborn(passport),
      ]);

      for (const crib of [ownCrib, motherPassportCrib]) {
        expect(crib).toMatchObject({ rut: '', identityStatus: 'provisional' });
      }
    }
  );

  it('keeps a RUN the nurse entered in HHR instead of the folio', () => {
    const local = {
      ...seed(newborn('7906953')),
      rut: '11.111.111-1',
      specialty: Specialty.PEDIATRIA,
    };
    expect(
      syncedCrib(record({ H5C1: { ...seed(mother()), clinicalCrib: local } }), [
        mother(),
        newborn('7906953'),
      ])?.rut
    ).toBe('11.111.111-1');
  });
});
