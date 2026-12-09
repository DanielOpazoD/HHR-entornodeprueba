import type {
  ClinicalDocumentRecord,
  ClinicalDocumentTemplate,
} from '@/domain/clinical-documents/entities';
import { doesClinicalDocumentMatchPatientIdentity } from '@/domain/clinical-episode/clinicalEpisode';

export const resolveSelectedClinicalTemplateId = (
  templates: ClinicalDocumentTemplate[],
  selectedTemplateId: string
): string => {
  if (templates.some(template => template.id === selectedTemplateId)) {
    return selectedTemplateId;
  }

  return templates[0]?.id || 'epicrisis';
};

export const filterClinicalDocumentsForCurrentEpisode = ({
  documents,
  currentEpisodeKey,
  currentPatientRut,
}: {
  documents: ClinicalDocumentRecord[];
  currentEpisodeKey: string;
  currentPatientRut?: string;
}): ClinicalDocumentRecord[] =>
  documents.filter(
    document =>
      document.status !== 'archived' &&
      document.episodeKey === currentEpisodeKey &&
      doesClinicalDocumentMatchPatientIdentity(document, currentPatientRut)
  );

export const resolveNextSelectedClinicalDocumentId = (
  documents: ClinicalDocumentRecord[],
  previousSelectedDocumentId: string | null
): string | null => {
  if (!previousSelectedDocumentId) {
    return documents[0]?.id || null;
  }

  return documents.some(document => document.id === previousSelectedDocumentId)
    ? previousSelectedDocumentId
    : documents[0]?.id || null;
};
