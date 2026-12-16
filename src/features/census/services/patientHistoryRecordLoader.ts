import type { DailyRecordPatientHistoryState } from '@/types/domain/dailyRecordSlices';
import { isCalendarDate } from '@/utils/clinicalDateUtils';
import type { PatientData } from '@/types/domain/patient';
import {
  resolveMovementDocumentType,
  resolveMovementHistoricalAdmissionDate,
  type DischargeData,
  type TransferData,
} from '@/types/domain/movements';
import type { HospitalizationEvent } from '@/types/domain/patientMaster';
import {
  visitLocalRecords,
  getRecordsRange,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  getRecordPagesFromFirestore,
  getRecordsRangeFromFirestore,
} from '@/services/storage/firestore';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { getTodayISO } from '@/utils/dateCoreUtils';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { isMovementDeleted } from '@/domain/movements/movementTombstonePolicy';
import { documentIdentityKey } from '@/utils/rutUtils';

export interface PatientHistoryLoadOptions {
  documentType?: PatientData['documentType'];
  dateRange?: { startDate: string; endDate: string };
  hospitalizationHints?: HospitalizationEvent[];
  lastAdmission?: string;
  lastDischarge?: string;
  forceFullRemoteHydration?: boolean;
  signal?: AbortSignal;
  onProgress?: (recordsRead: number) => void;
}

type HistoryPatient = Pick<
  PatientData,
  'patientName' | 'admissionDate' | 'admissionOrigin' | 'admissionTime' | 'clinicalEpisodeId'
>;
type MatchesDocument = (rut: string | undefined, type?: PatientData['documentType']) => boolean;

export type PatientHistoryRecord = ReturnType<typeof projectPatientHistoryRecord>;

const projectPatientHistoryRecord = (
  record: DailyRecordPatientHistoryState,
  matchesDocument: MatchesDocument
) => {
  const beds: { bedId: string; patient: HistoryPatient | null; crib: HistoryPatient | null }[] = [];
  const occupant = (value?: PatientData): HistoryPatient | null => {
    if (!value || !matchesDocument(value.rut, value.documentType)) return null;
    const { patientName, admissionDate, admissionOrigin, admissionTime, clinicalEpisodeId } = value;
    return { patientName, admissionDate, admissionOrigin, admissionTime, clinicalEpisodeId };
  };
  for (const [bedId, value] of Object.entries(record.beds)) {
    const patient = occupant(value);
    const crib = occupant(value.clinicalCrib);
    if (patient || crib) beds.push({ bedId, patient, crib });
  }

  const departure = (movement: DischargeData | TransferData) => {
    const { bedId, bedName, bedType, time, originalData } = movement;
    const snapshot =
      originalData && matchesDocument(originalData.rut, originalData.documentType)
        ? originalData
        : undefined;
    return {
      bedId,
      bedName,
      bedType,
      time,
      clinicalEpisodeId:
        resolveAccreditedClinicalEpisodeId(movement) ??
        resolveAccreditedClinicalEpisodeId(snapshot),
      admissionDate: resolveMovementHistoricalAdmissionDate({
        admissionDate: movement.admissionDate,
        originalData: snapshot,
      }),
    };
  };
  const matchesMovement = (movement: DischargeData | TransferData) =>
    !isMovementDeleted(movement) &&
    matchesDocument(movement.rut, resolveMovementDocumentType(movement));

  return {
    date: record.date,
    beds,
    discharges: (record.discharges ?? [])
      .filter(matchesMovement)
      .map(m => ({ ...departure(m), status: m.status, dischargeType: m.dischargeType })),
    transfers: (record.transfers ?? []).filter(matchesMovement).map(m => ({
      ...departure(m),
      evacuationMethod: m.evacuationMethod,
      receivingCenter: m.receivingCenter,
    })),
  };
};

const resolveHistoryRange = (options?: PatientHistoryLoadOptions) => {
  let admission = '',
    close = '';
  for (const { type, date } of options?.hospitalizationHints ?? []) {
    if (type === 'Ingreso') {
      if (date > admission) admission = date;
    } else if (date > close) close = date;
  }
  const startDate = admission || options?.lastAdmission;
  if (!startDate) return null;
  close ||= options?.lastDischarge || '';
  const endDate = close >= startDate ? close : getTodayISO();
  return { startDate, endDate: endDate >= startDate ? endDate : startDate };
};

// The history tolerates leading zeros in legacy RUTs. Passport keys carry their own prefix.
const historyDocumentKey = (rut: string | undefined, type?: PatientData['documentType']) =>
  documentIdentityKey(rut, type).replace(/^0+/, '');

export const loadPatientHistoryRecords = async (
  rut: string,
  options?: PatientHistoryLoadOptions
) => {
  options?.signal?.throwIfAborted();
  const key = historyDocumentKey(rut, options?.documentType);
  const matchesDocument: MatchesDocument = (value, type) =>
    Boolean(key) && historyDocumentKey(value, type) === key;
  const matches = new Map<string, PatientHistoryRecord>();
  const collect = (record: DailyRecordPatientHistoryState) => {
    options?.signal?.throwIfAborted();
    const day = projectPatientHistoryRecord(record, matchesDocument);
    // The last occurrence of a day wins, including a correction removing this patient.
    if (day.beds.length || day.discharges.length || day.transfers.length)
      matches.set(day.date, day);
    else matches.delete(day.date);
  };
  const range = options?.forceFullRemoteHydration
    ? null
    : (options?.dateRange ?? resolveHistoryRange(options));
  if (range) {
    if (
      !isCalendarDate(range.startDate) ||
      !isCalendarDate(range.endDate) ||
      range.startDate > range.endDate
    ) {
      throw new Error('Invalid history date range');
    }
  }
  const remoteEnabled = isFirestoreEnabled();
  if (remoteEnabled) {
    try {
      let read = 0;
      const collectPage = (page: DailyRecordPatientHistoryState[]) => {
        page.forEach(collect);
        read += page.length;
        options?.onProgress?.(read);
      };
      if (range) {
        collectPage(
          await getRecordsRangeFromFirestore(range.startDate, range.endDate, {
            requireServer: true,
          })
        );
      } else {
        for await (const page of getRecordPagesFromFirestore(options?.signal)) collectPage(page);
      }
      options?.signal?.throwIfAborted();
      return { records: [...matches.values()], source: 'server' as const };
    } catch {
      options?.signal?.throwIfAborted();
      // Never mix a partial server traversal with the local fallback.
      matches.clear();
    }
  }
  if (range) (await getRecordsRange(range.startDate, range.endDate)).forEach(collect);
  else await visitLocalRecords(collect);
  options?.signal?.throwIfAborted();
  return {
    records: [...matches.values()],
    source: remoteEnabled ? ('local' as const) : ('local-only' as const),
  };
};
