import { vi } from 'vitest';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';

export const historicalRecord: DailyRecord = {
  date: '2026-07-25',
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  activeExtraBeds: [],
  lastUpdated: 'before',
};

export const motherAndNewbornDiff: CensusImportDiff = {
  admissions: [
    {
      bedId: 'H4C1',
      isCma: false,
      patient: {
        ...EMPTY_PATIENT,
        bedId: 'H4C1',
        patientName: 'Miduc Enudovur Mopef Tinu Genavi',
        rut: '10.000.106-3',
        clinicalEpisodeId: '143100',
        admissionDate: '2026-07-26',
        admissionTime: '03:27',
        clinicalCrib: {
          ...EMPTY_PATIENT,
          bedId: 'H4C1',
          bedMode: 'Cuna',
          patientName: 'RN de Miduc Tinu Genavi',
          clinicalEpisodeId: '143101',
          admissionDate: '2026-07-26',
          admissionTime: '05:10',
        },
      },
      source: {
        encounterId: '143100',
        run: '100001063',
        firstGivenName: 'Miduc Enudovur Mopef',
        firstFamilyName: 'Tinu',
        secondFamilyName: 'Genavi',
        admissionDatetime: '2026-07-26T03:27:00-06:00',
        room: 'H4',
        bed: 'C1',
        verifiedBedPlacement: {
          source: 'patient-flow-report',
          bedId: 'H4C1',
          changedAt: '2026-07-26T03:27:00',
        },
      },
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
};

const getForDate = vi.fn(async (day: string) => (day === '2026-07-25' ? historicalRecord : null));

const confirmedWrite = vi.fn<DailyRecordRepositoryPort['updatePartial']>(async date => ({
  date,
  savedHere: true,
  state: 'confirmed',
  localCopy: 'current',
}));
export const repository = {
  updatePartial: confirmedWrite,
  getForDate,
  getAuthoritativeForDate: getForDate,
  getLocalForDateWithMeta: vi.fn(async () => ({
    record: null,
    hasPendingWrites: false,
    hasPendingWritesForDate: false,
    writeState: 'none' as const,
  })),
} as unknown as DailyRecordRepositoryPort;

export const resetPreviousDayAdmissionFixtures = () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-26T12:00:00Z'));
  vi.clearAllMocks();
  confirmedWrite.mockReset();
  vi.mocked(repository.getForDate).mockImplementation(async day =>
    day === '2026-07-25' ? historicalRecord : null
  );
  vi.mocked(repository.getLocalForDateWithMeta).mockResolvedValue({
    record: null,
    hasPendingWrites: false,
    hasPendingWritesForDate: false,
    writeState: 'none',
  });
};
