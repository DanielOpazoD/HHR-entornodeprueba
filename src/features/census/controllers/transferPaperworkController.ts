import type { TransferData, TransferPaperworkDraft } from '@/types/domain/movements';
import { resolveMovementHistoricalAdmissionDate } from '@/types/domain/movements';
import { isCalendarDate } from '@/utils/clinicalDateUtils';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { formatRut, isValidRut } from '@/utils/rutUtils';
import { getTransferCenterLabel } from '@/features/census/controllers/censusTransfersTableController';
import { resolveMovementDisplayDate } from '@/features/census/controllers/censusMovementDatePresentationController';
import type { TransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import type { PatientData } from '@/types/domain/patient';

export const isTransferPaperworkEnabled = () =>
  import.meta.env.VITE_TRANSFER_PAPERWORK_PILOT === 'true';

export const getTransferPaperworkSubject = (
  patient: Pick<PatientData, 'clinicalEpisodeId' | 'patientName' | 'rut' | 'admissionDate'>
) =>
  JSON.stringify([
    patient.clinicalEpisodeId,
    patient.patientName,
    patient.rut,
    patient.admissionDate,
  ]);

type TransferPaperworkSource = Pick<
  TransferData,
  | 'patientName'
  | 'rut'
  | 'clinicalEpisodeId'
  | 'originalData'
  | 'age'
  | 'insurance'
  | 'admissionDate'
  | 'movementDate'
  | 'time'
  | 'diagnosis'
  | 'evacuationMethod'
  | 'evacuationMethodOther'
  | 'receivingCenter'
  | 'receivingCenterOther'
  | 'transferEscort'
>;

const displayDate = (date?: string): string =>
  date && isCalendarDate(date) ? formatDateDDMMYYYY(date) : '';

const getEpisodeSnapshot = (transfer: Pick<TransferData, 'clinicalEpisodeId' | 'originalData'>) => {
  const patient = transfer.originalData;
  if (
    patient?.clinicalEpisodeId &&
    transfer.clinicalEpisodeId &&
    patient.clinicalEpisodeId !== transfer.clinicalEpisodeId
  ) {
    return undefined;
  }
  return patient;
};

export const getTransferPaperworkSourceValues = (
  transfer: TransferPaperworkSource,
  recordDate: string
): Record<string, string> => {
  const snapshot = getEpisodeSnapshot(transfer);
  const rut = transfer.rut?.trim() || '';
  const run =
    (!transfer.originalData || snapshot) &&
    snapshot?.documentType !== 'Pasaporte' &&
    /^[\d.]+-?[\dkK]$/.test(rut) &&
    isValidRut(rut)
      ? formatRut(rut)
      : '';
  const fields = {
    receivingCenter: getTransferCenterLabel(transfer),
    hospitalOrigin: 'Hospital Hanga Roa',
    diagnosis: transfer.diagnosis,
    transport:
      transfer.evacuationMethod === 'Otro'
        ? transfer.evacuationMethodOther
        : transfer.evacuationMethod,
    escort: transfer.evacuationMethod === 'Aerocardal' ? '' : transfer.transferEscort,
    age: transfer.age || snapshot?.age,
    birthDate: displayDate(snapshot?.birthDate),
    sex: snapshot?.biologicalSex,
    insurance: transfer.insurance || snapshot?.insurance,
    admissionDate: displayDate(
      resolveMovementHistoricalAdmissionDate({ ...transfer, originalData: snapshot })
    ),
    transferDate: displayDate(
      resolveMovementDisplayDate(recordDate, transfer.movementDate, transfer.time)
    ),
    transferTime: transfer.time,
  };
  const knownFields: Record<string, string> = {
    patientName: transfer.patientName?.trim() || '',
    rut: run,
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value?.trim()) knownFields[key] = value.trim();
  }
  return knownFields;
};

export const getRecordedTransferAssessments = (
  transfer: Pick<TransferData, 'clinicalEpisodeId' | 'originalData'>
): { label: string; value: string }[] => {
  const scores = getEpisodeSnapshot(transfer)?.evaluationScores;
  const braden = scores?.braden;
  const downton = scores?.downton;
  const cudyr = scores?.cudyr;
  const assessments = [
    {
      label: 'Braden',
      parts: [braden?.total, braden?.severity, displayDate(braden?.recordedDate)],
    },
    {
      label: 'Downton',
      parts: [downton?.total, downton?.severity, displayDate(downton?.recordedDate)],
    },
    {
      label: 'CUDYR registrado',
      parts: [cudyr?.category, displayDate(cudyr?.recordedDate)],
    },
  ];
  return assessments.flatMap(({ label, parts }) => {
    if (parts[0] == null && !parts[1]) return [];
    return [{ label, value: parts.filter(part => part != null && part !== '').join(' · ') }];
  });
};

export const buildTransferPaperworkDraft = (
  pack: TransferPaperworkPack,
  values: Readonly<Record<string, string>>,
  sources: Readonly<Record<string, string>>,
  previous: TransferPaperworkDraft | undefined,
  updatedAt: string
): TransferPaperworkDraft => {
  const editable = new Map<string, number>([['assessmentNote', 1500]]);
  for (const document of pack.documents) {
    for (const field of document.fields) {
      if (!Object.hasOwn(sources, field.key)) editable.set(field.key, field.maxLength ?? 250);
    }
  }
  const nextValues = { ...previous?.values };
  for (const [key, maxLength] of editable) {
    if (!Object.hasOwn(values, key)) continue;
    const value = values[key]?.trim().slice(0, maxLength);
    if (value) nextValues[key] = value;
    else delete nextValues[key];
  }
  return {
    version: 1,
    updatedAt,
    templateVersions: Object.fromEntries(
      pack.documents.map(document => [document.id, document.version])
    ),
    values: nextValues,
  };
};
