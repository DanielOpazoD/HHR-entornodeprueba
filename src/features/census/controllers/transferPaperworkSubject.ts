import type {
  TransferData,
  TransferPaperworkDocumentRecord,
  TransferPaperworkDraft,
} from '@/types/domain/movements';
import type { PatientData } from '@/types/domain/patient';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';

export const getTransferPaperworkSubject = (
  patient: Pick<
    PatientData,
    'clinicalEpisodeId' | 'patientName' | 'rut' | 'documentType' | 'admissionDate' | 'admissionTime'
  >
) => {
  const episodeId = resolveAccreditedClinicalEpisodeId(patient);
  return episodeId
    ? JSON.stringify(['episode', episodeId])
    : JSON.stringify([
        'legacy',
        patient.patientName,
        patient.documentType,
        patient.rut,
        patient.admissionDate,
        patient.admissionTime,
      ]);
};

export const getTransferEpisodeSnapshot = (
  transfer: Pick<TransferData, 'clinicalEpisodeId' | 'originalData'>
) => {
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

/** Imported movements can carry a preparation in their episode snapshot before a center is known. */
export const getSavedMovementPaperwork = (
  transfer: TransferData,
  hospitalId: string
): TransferPaperworkDraft | undefined => {
  const saved = transfer.paperwork?.[hospitalId];
  if (saved) return saved;
  const patient = getTransferEpisodeSnapshot(transfer);
  if (!patient) return undefined;
  const sameEpisode =
    transfer.clinicalEpisodeId && transfer.clinicalEpisodeId === patient.clinicalEpisodeId;
  if (
    !sameEpisode &&
    (!transfer.rut || patient.patientName !== transfer.patientName || patient.rut !== transfer.rut)
  ) {
    return undefined;
  }
  const preparation = patient.transferPaperwork?.[hospitalId];
  return preparation?.subject === getTransferPaperworkSubject(patient)
    ? preparation.draft
    : undefined;
};

export const clearTransferPaperworkDocumentReview = (
  documents: Record<string, TransferPaperworkDocumentRecord>,
  documentId: string
) => {
  const record = documents[documentId];
  if (record?.sent) {
    documents[documentId] = {
      sent: record.sent,
      ...(record.sentHistory ? { sentHistory: record.sentHistory } : {}),
    };
  } else {
    delete documents[documentId];
  }
};

export const invalidateTransferPaperworkReview = (
  draft: TransferPaperworkDraft,
  updatedAt: string
): TransferPaperworkDraft => {
  const documents = { ...draft.documents };
  const reviewedIds = Object.keys(documents).filter(id => documents[id]?.review);
  if (!reviewedIds.length) return draft;
  for (const id of reviewedIds) clearTransferPaperworkDocumentReview(documents, id);
  const next: TransferPaperworkDraft = { ...draft, updatedAt, documents };
  if (!Object.keys(documents).length) delete next.documents;
  return next;
};
