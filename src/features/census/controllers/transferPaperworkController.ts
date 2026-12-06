import type { TransferData, TransferPaperworkDraft } from '@/types/domain/movements';
import { resolveMovementHistoricalAdmissionDate } from '@/types/domain/movements';
import { isCalendarDate } from '@/utils/clinicalDateUtils';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { formatRut, isValidRut } from '@/utils/rutUtils';
import { getTransferCenterLabel } from '@/features/census/controllers/censusTransfersTableController';
import { resolveMovementDisplayDate } from '@/features/census/controllers/censusMovementDatePresentationController';
import {
  resolveTransferPaperworkPack,
  transferPaperworkSharedFields,
  type TransferPaperworkDocument,
  type TransferPaperworkPack,
} from '@/features/census/services/transfer-paperwork/catalog';
import { TransferPaperworkDownloadError } from '@/features/census/services/transfer-paperwork/templateValues';
import { resolveTransferPaperworkTemplateValues } from '@/features/census/services/transfer-paperwork/templateValues';
import { fieldValueDigest } from '@/services/storage/sync/fieldWriteAttribution';
import {
  getTransferPaperworkDocumentConfiguration,
  type TransferPaperworkConfiguration,
  type TransferPaperworkDocumentConfiguration,
} from '@/features/census/services/transfer-paperwork/configuration';
import type { PatientData } from '@/types/domain/patient';
import {
  clearTransferPaperworkDocumentReview,
  getSavedMovementPaperwork,
  getTransferEpisodeSnapshot,
  getTransferPaperworkSubject,
  invalidateTransferPaperworkReview,
} from './transferPaperworkSubject';

export { isTransferPaperworkEnabled } from '@/features/census/services/transfer-paperwork/pilotFlag';
export {
  getSavedMovementPaperwork,
  getTransferPaperworkSubject,
  invalidateTransferPaperworkReview,
};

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

export const getTransferPaperworkSourceValues = (
  transfer: TransferPaperworkSource,
  recordDate: string
): Record<string, string> => {
  const snapshot = getTransferEpisodeSnapshot(transfer);
  const rut = transfer.rut?.trim() || '';
  const run =
    (!transfer.originalData || snapshot) &&
    snapshot?.documentType !== 'Pasaporte' &&
    /^[\d.]+-?[\dkK]$/.test(rut) &&
    isValidRut(rut)
      ? formatRut(rut)
      : '';
  const fields = {
    patientDocument: snapshot?.documentType === 'Pasaporte' ? rut : run,
    requestDate: displayDate(recordDate),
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
    ambulancePhysician: snapshot?.treatingPhysicianName,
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
  const scores = getTransferEpisodeSnapshot(transfer)?.evaluationScores;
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

export const resolvePreTransferPaperworkPreview = (
  patient: PatientData,
  movement: Pick<
    TransferPaperworkSource,
    | 'time'
    | 'receivingCenter'
    | 'receivingCenterOther'
    | 'evacuationMethod'
    | 'evacuationMethodOther'
    | 'transferEscort'
  >,
  recordDate: string
) => {
  const prepared: TransferPaperworkSource = {
    ...movement,
    patientName: patient.patientName,
    rut: patient.rut,
    originalData: patient,
    clinicalEpisodeId: patient.clinicalEpisodeId,
    diagnosis: patient.pathology,
  };
  return {
    sourceValues: getTransferPaperworkSourceValues(prepared, recordDate),
    assessments: getRecordedTransferAssessments(prepared),
  };
};

export interface TransferPaperworkAction {
  type: 'review' | 'reopen' | 'send';
  documentId: string;
}

interface TransferPaperworkDocumentStatus {
  state: 'pending-review' | 'reviewed' | 'sent';
  reviewedAt?: string;
  sentAt?: string;
  lastSentAt?: string;
}

const documentRevision = (
  document: TransferPaperworkDocument,
  values: Readonly<Record<string, string>>,
  sources: Readonly<Record<string, string>>,
  configuration?: TransferPaperworkDocumentConfiguration
): string | undefined => {
  const destination = sources.receivingCenter ?? '';
  try {
    const resolved = resolveTransferPaperworkTemplateValues(
      document,
      { ...values, ...sources },
      configuration
    );
    return fieldValueDigest([
      document.id,
      document.version,
      resolveTransferPaperworkPack(destination)?.id ??
        destination.normalize('NFC').trim().toLocaleLowerCase('es-CL').replace(/\s+/g, ' '),
      Object.fromEntries(resolved),
    ]);
  } catch (error) {
    if (error instanceof TransferPaperworkDownloadError) return undefined;
    throw error;
  }
};

export const getTransferPaperworkDocumentStatus = (
  document: TransferPaperworkDocument,
  values: Readonly<Record<string, string>>,
  sources: Readonly<Record<string, string>>,
  draft?: TransferPaperworkDraft,
  configuration?: TransferPaperworkDocumentConfiguration
): TransferPaperworkDocumentStatus => {
  const record = draft?.documents?.[document.id];
  const review = record?.review;
  const sent = record?.sent;
  const previousSend = sent ? { lastSentAt: sent.sentAt } : {};
  if (!review || review.revision !== documentRevision(document, values, sources, configuration)) {
    return { state: 'pending-review', ...previousSend };
  }
  if (sent?.revision === review.revision && sent.reviewedAt === review.reviewedAt) {
    return { state: 'sent', reviewedAt: review.reviewedAt, sentAt: sent.sentAt, ...previousSend };
  }
  return { state: 'reviewed', reviewedAt: review.reviewedAt, ...previousSend };
};

export const buildTransferPaperworkDraft = (
  pack: TransferPaperworkPack,
  values: Readonly<Record<string, string>>,
  sources: Readonly<Record<string, string>>,
  previous: TransferPaperworkDraft | undefined,
  updatedAt: string,
  policy?: TransferPaperworkConfiguration
): TransferPaperworkDraft => {
  const editable = new Map<string, number>([
    ['assessmentNote', 1500],
    ...transferPaperworkSharedFields.map(field => [field.key, field.maxLength] as [string, number]),
  ]);
  const configurations = new Map(
    pack.documents.map(document => [
      document.id,
      policy && getTransferPaperworkDocumentConfiguration(policy, pack.id, document),
    ])
  );
  for (const document of pack.documents) {
    const configuration = configurations.get(document.id);
    for (const field of document.fields) {
      if (!Object.hasOwn(sources, field.key) && !configuration?.[field.key]) {
        editable.set(field.key, field.maxLength ?? 250);
      }
    }
  }
  const nextValues = { ...previous?.values };
  for (const [key, maxLength] of editable) {
    if (!Object.hasOwn(values, key)) continue;
    const value = Array.from(values[key]?.trim() ?? '')
      .slice(0, maxLength)
      .join('');
    if (value) nextValues[key] = value;
    else delete nextValues[key];
  }
  const documents = { ...previous?.documents };
  for (const document of pack.documents) {
    if (
      documents[document.id]?.review &&
      getTransferPaperworkDocumentStatus(
        document,
        nextValues,
        sources,
        previous,
        configurations.get(document.id)
      ).state === 'pending-review'
    ) {
      clearTransferPaperworkDocumentReview(documents, document.id);
    }
  }
  return {
    version: 1,
    updatedAt,
    templateVersions: Object.fromEntries(
      pack.documents.map(document => [document.id, document.version])
    ),
    values: nextValues,
    ...(Object.keys(documents).length ? { documents } : {}),
  };
};

export const applyTransferPaperworkAction = (
  pack: TransferPaperworkPack,
  action: TransferPaperworkAction,
  values: Readonly<Record<string, string>>,
  sources: Readonly<Record<string, string>>,
  previous: TransferPaperworkDraft | undefined,
  updatedAt: string,
  policy?: TransferPaperworkConfiguration
): TransferPaperworkDraft | undefined => {
  const document = pack.documents.find(item => item.id === action.documentId);
  if (!document) return undefined;
  const draft = buildTransferPaperworkDraft(pack, values, sources, previous, updatedAt, policy);
  const documents = { ...draft.documents };
  const current = documents[document.id];

  if (action.type === 'reopen') {
    if (!previous?.documents?.[document.id]?.review) return undefined;
    clearTransferPaperworkDocumentReview(documents, document.id);
    draft.documents = documents;
    if (!Object.keys(documents).length) delete draft.documents;
    return draft;
  }

  const configuration =
    policy && getTransferPaperworkDocumentConfiguration(policy, pack.id, document);
  const revision = documentRevision(document, draft.values, sources, configuration);
  const submittedRevision = documentRevision(
    document,
    { ...previous?.values, ...values },
    sources,
    configuration
  );
  if (!revision || revision !== submittedRevision) return undefined;

  if (action.type === 'review') {
    // A reopened form must have a distinct review instance, even when its contents match.
    if (
      !current?.review &&
      current?.sent?.revision === revision &&
      current.sent.reviewedAt === updatedAt
    ) {
      return undefined;
    }
    documents[document.id] = current?.review
      ? current
      : { ...current, review: { revision, reviewedAt: updatedAt } };
  } else {
    const { review, sent, sentHistory } = current ?? {};
    if (!review || (sent?.revision === review.revision && sent.reviewedAt === review.reviewedAt)) {
      return undefined;
    }
    documents[document.id] = {
      review,
      sent: { ...review, sentAt: updatedAt },
      ...(sent ? { sentHistory: [...(sentHistory ?? []), sent].slice(-5) } : {}),
    };
  }
  return { ...draft, documents };
};
