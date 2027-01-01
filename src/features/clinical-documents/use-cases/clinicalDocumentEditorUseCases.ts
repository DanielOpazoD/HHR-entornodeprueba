import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import {
  buildClinicalDocumentActor,
  serializeClinicalDocument,
} from '../controllers/clinicalDocumentWorkspaceController';
import type { ClinicalDocumentDraftBaseState } from '../hooks/clinicalDocumentDraftReducer';
import { executePersistClinicalDocumentDraft } from '@/features/clinical-documents/services/clinicalDocumentUseCases';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';

export type ClinicalDocumentDraftLoadResolution =
  | { kind: 'clear' }
  | { kind: 'preserve' }
  | {
      kind: 'load';
      document: ClinicalDocumentRecord | null;
      snapshot: string;
    }
  | {
      kind: 'stage_remote';
      document: ClinicalDocumentRecord;
      snapshot: string;
    };

interface ResolveClinicalDocumentDraftLoadInput {
  documents: ClinicalDocumentRecord[];
  selectedDocumentId: string | null;
  currentDraft: ClinicalDocumentRecord | null;
  baseState: ClinicalDocumentDraftBaseState;
  hasLocalDraftChanges: boolean;
}

export const resolveClinicalDocumentDraftLoad = ({
  documents,
  selectedDocumentId,
  currentDraft,
  baseState,
  hasLocalDraftChanges,
}: ResolveClinicalDocumentDraftLoadInput): ClinicalDocumentDraftLoadResolution => {
  if (!selectedDocumentId) {
    return { kind: 'clear' };
  }

  const incoming = documents.find(document => document.id === selectedDocumentId) ?? null;
  const sameDocument = currentDraft?.id === selectedDocumentId;
  if (sameDocument && !incoming) return { kind: 'preserve' };
  if (
    sameDocument &&
    hasLocalDraftChanges &&
    (!incoming?.audit.updatedAt || incoming.audit.updatedAt === baseState.updatedAt)
  ) {
    return { kind: 'preserve' };
  }

  // Only the reducer takes ownership of a copy. Repeated subscription echoes
  // should not replace the editor or its selection.
  const snapshot = serializeClinicalDocument(incoming);
  if (sameDocument && snapshot === baseState.snapshot) return { kind: 'preserve' };
  if (sameDocument && hasLocalDraftChanges && incoming) {
    return { kind: 'stage_remote', document: incoming, snapshot };
  }
  return { kind: 'load', document: incoming, snapshot };
};

interface PersistClinicalDocumentEditorDraftInput {
  record: ClinicalDocumentRecord;
  hospitalId: string;
  role: string;
  user: {
    uid?: string;
    email?: string | null;
    displayName?: string | null;
  };
  reason: 'autosave' | 'manual' | 'admin_fix';
}

export const executePersistClinicalDocumentEditorDraft = (
  input: PersistClinicalDocumentEditorDraftInput
): Promise<ApplicationOutcome<ClinicalDocumentRecord | null>> =>
  executePersistClinicalDocumentDraft(
    input.record,
    input.hospitalId,
    buildClinicalDocumentActor(input.user, input.role),
    input.reason
  );
