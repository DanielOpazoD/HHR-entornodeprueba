import type {
  ClinicalDocSummary,
  SelectedPatientDetail,
} from '@/features/census/components/global-search/globalSearchContracts';

import { parseLegacyClinicalEpisodeKey } from '@/domain/clinical-episode/clinicalEpisode';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';

// A shared admission date is not an episode ID. Only a verified match can be queried.
export function resolveDocumentLookup(
  patient: SelectedPatientDetail | null,
  compositeKey: string,
  explicitId?: string
) {
  const parsed = parseLegacyClinicalEpisodeKey(compositeKey);
  if (!parsed || patient?.isLoadingHistory) return null;
  const admissions = new Set<string>();
  for (const event of patient?.master.hospitalizations ?? []) {
    if (event.type === 'Ingreso') admissions.add(event.date);
  }
  let shared = false;
  let matchedId: string | undefined;
  for (const { admission, sharedAdmissionDate, clinicalEpisodeId } of patient?.episodes ?? []) {
    if (admission.type !== 'Ingreso') continue;
    admissions.add(admission.date);
    if (admission.date !== parsed.admissionDate) continue;
    if (sharedAdmissionDate) shared = true;
    if (!explicitId || clinicalEpisodeId === explicitId) matchedId = clinicalEpisodeId;
  }
  const canonical = resolveAccreditedClinicalEpisodeId({
    clinicalEpisodeId: explicitId || matchedId,
  });
  if (shared && (!explicitId || !matchedId || !canonical)) return null;
  return { parsed, admissions, shared, canonical, key: canonical || compositeKey };
}

interface ClinicalDocumentSummarySource {
  id?: string;
  episodeKey?: string;
  documentType?: string;
  status?: string;
  audit?: {
    createdAt?: string;
    createdBy?: {
      displayName?: string;
    };
    updatedAt?: string;
  };
}

export const summarizeClinicalDocuments = (
  documents: ClinicalDocumentSummarySource[],
  fallbackEpisodeKey: string
): ClinicalDocSummary[] =>
  documents.map(document => ({
    id: document.id || '',
    episodeKey: document.episodeKey || fallbackEpisodeKey,
    documentType: document.documentType || '',
    status: document.status || '',
    createdAt: document.audit?.createdAt || '',
    createdBy: document.audit?.createdBy?.displayName || '',
    updatedAt: document.audit?.updatedAt || '',
  }));
