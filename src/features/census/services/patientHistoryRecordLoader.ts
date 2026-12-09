import type { DailyRecordPatientHistoryState } from '@/types/domain/dailyRecordSlices';
import { isCalendarDate } from '@/utils/clinicalDateUtils';
import type { PatientData } from '@/types/domain/patient';
import {
  resolveMovementDocumentType,
  type DischargeData,
  type TransferData,
} from '@/types/domain/movements';
import type { HospitalizationEvent } from '@/types/domain/patientMaster';
import {
  getAllRecords,
  getRecordsRange,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import {
  getRecordPagesFromFirestore,
  getRecordsRangeFromFirestore,
} from '@/services/storage/firestore';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { getTodayISO } from '@/utils/dateCoreUtils';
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
type HistoryCrib = Pick<
  NonNullable<PatientData['clinicalCrib']>,
  'patientName' | 'admissionDate' | 'clinicalEpisodeId'
>;
type MatchesDocument = (rut: string | undefined, type?: PatientData['documentType']) => boolean;

export interface PatientHistoryRecord {
  date: string;
  beds: { bedId: string; patient: HistoryPatient | null; crib: HistoryCrib | null }[];
  discharges: Pick<
    DischargeData,
    'bedId' | 'bedName' | 'bedType' | 'time' | 'status' | 'dischargeType' | 'clinicalEpisodeId'
  >[];
  transfers: Pick<
    TransferData,
    | 'bedId'
    | 'bedName'
    | 'bedType'
    | 'time'
    | 'evacuationMethod'
    | 'receivingCenter'
    | 'clinicalEpisodeId'
  >[];
}

const projectPatientHistoryRecord = (
  record: DailyRecordPatientHistoryState,
  matchesDocument: MatchesDocument
): PatientHistoryRecord => {
  const beds: PatientHistoryRecord['beds'] = [];
  for (const [bedId, patient] of Object.entries(record.beds)) {
    const { clinicalCrib } = patient;
    const matchedPatient = matchesDocument(patient.rut, patient.documentType)
      ? {
          patientName: patient.patientName,
          admissionDate: patient.admissionDate,
          admissionOrigin: patient.admissionOrigin,
          admissionTime: patient.admissionTime,
          ...(patient.clinicalEpisodeId ? { clinicalEpisodeId: patient.clinicalEpisodeId } : {}),
        }
      : null;
    const matchedCrib =
      clinicalCrib && matchesDocument(clinicalCrib.rut, clinicalCrib.documentType)
        ? {
            patientName: clinicalCrib.patientName,
            admissionDate: clinicalCrib.admissionDate,
            ...(clinicalCrib.clinicalEpisodeId
              ? { clinicalEpisodeId: clinicalCrib.clinicalEpisodeId }
              : {}),
          }
        : null;
    if (matchedPatient || matchedCrib)
      beds.push({ bedId, patient: matchedPatient, crib: matchedCrib });
  }

  const matchesMovement = (movement: DischargeData | TransferData) =>
    !isMovementDeleted(movement) &&
    matchesDocument(movement.rut, resolveMovementDocumentType(movement));

  return {
    date: record.date,
    beds,
    discharges: (record.discharges ?? [])
      .filter(matchesMovement)
      .map(({ bedId, bedName, bedType, time, status, dischargeType, clinicalEpisodeId }) => ({
        bedId,
        bedName,
        bedType,
        time,
        status,
        dischargeType,
        ...(clinicalEpisodeId ? { clinicalEpisodeId } : {}),
      })),
    transfers: (record.transfers ?? [])
      .filter(matchesMovement)
      .map(
        ({
          bedId,
          bedName,
          bedType,
          time,
          evacuationMethod,
          receivingCenter,
          clinicalEpisodeId,
        }) => ({
          bedId,
          bedName,
          bedType,
          time,
          evacuationMethod,
          receivingCenter,
          ...(clinicalEpisodeId ? { clinicalEpisodeId } : {}),
        })
      ),
  };
};

const resolveLatestAdmissionDateHint = (options?: PatientHistoryLoadOptions): string | null => {
  const admissionHint = (options?.hospitalizationHints ?? [])
    .filter(event => event.type === 'Ingreso')
    .map(event => event.date)
    .sort()
    .at(-1);

  return admissionHint || options?.lastAdmission || null;
};

const resolveLatestCloseDateHint = (options?: PatientHistoryLoadOptions): string | null => {
  const closeHint = (options?.hospitalizationHints ?? [])
    .filter(
      event =>
        event.type === 'Egreso' || event.type === 'Traslado' || event.type === 'Fallecimiento'
    )
    .map(event => event.date)
    .sort()
    .at(-1);

  return closeHint || options?.lastDischarge || null;
};

const resolveRemoteHistoryRange = (
  options?: PatientHistoryLoadOptions
): { startDate: string; endDate: string } | null => {
  const startDate = resolveLatestAdmissionDateHint(options);
  if (!startDate) {
    return null;
  }

  const latestKnownCloseDate = [resolveLatestCloseDateHint(options)]
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1);
  const today = getTodayISO();
  const endDate =
    latestKnownCloseDate && latestKnownCloseDate >= startDate ? latestKnownCloseDate : today;

  return {
    startDate,
    endDate: endDate >= startDate ? endDate : startDate,
  };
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
  const project = (record: DailyRecordPatientHistoryState) =>
    projectPatientHistoryRecord(record, matchesDocument);

  const remoteRange = options?.forceFullRemoteHydration
    ? null
    : (options?.dateRange ?? resolveRemoteHistoryRange(options));
  if (remoteRange) {
    if (
      !isCalendarDate(remoteRange.startDate) ||
      !isCalendarDate(remoteRange.endDate) ||
      remoteRange.startDate > remoteRange.endDate
    ) {
      throw new Error('Invalid history date range');
    }
  }
  const remoteEnabled = isFirestoreEnabled();
  if (remoteEnabled) {
    try {
      const records: PatientHistoryRecord[] = [];
      if (remoteRange) {
        records.push(
          ...(
            await getRecordsRangeFromFirestore(remoteRange.startDate, remoteRange.endDate, {
              requireServer: true,
            })
          ).map(project)
        );
        options?.signal?.throwIfAborted();
        options?.onProgress?.(records.length);
      } else {
        for await (const page of getRecordPagesFromFirestore(options?.signal)) {
          records.push(...page.map(project));
          options?.onProgress?.(records.length);
        }
      }
      options?.signal?.throwIfAborted();
      // Successful server reads are authoritative, including removed/absent days.
      // A history lookup must not overwrite the editable census cache.
      return { records, source: 'server' as const };
    } catch {
      options?.signal?.throwIfAborted();
      // Local data remains useful, but must never be presented as a complete server read.
    }
  }
  const records = remoteRange
    ? await getRecordsRange(remoteRange.startDate, remoteRange.endDate)
    : Object.values(await getAllRecords());
  options?.signal?.throwIfAborted();
  return {
    records: records.map(project),
    source: remoteEnabled ? ('local' as const) : ('local-only' as const),
  };
};
