import { queryClient, queryKeys } from '@/config/queryClient';
import type { QueryFilters } from '@tanstack/react-query';
import type {
  ClinicalDocumentAuditActor,
  ClinicalDocumentRecord,
} from '@/domain/clinical-documents/entities';
import { resolveClinicalDocumentPatientIdentifier } from '@/domain/clinical-episode/clinicalEpisode';
import { appendClinicalDocumentVersionHistory } from '@/domain/clinical-documents/versionHistory';
import {
  createApplicationFailed,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';

import { ClinicalDocumentRepository } from '@/services/repositories/ClinicalDocumentRepository';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import {
  loadExecuteWriteAuditEvent,
  type WriteAuditEvent,
} from '@/application/audit/writeAuditEventUseCaseLoader';

export type ClinicalDocumentPort = Pick<
  typeof ClinicalDocumentRepository,
  | 'get'
  | 'listByEpisode'
  | 'listByEpisodeKeys'
  | 'saveDraft'
  | 'createDraft'
  | 'delete'
  | 'subscribeByEpisode'
  | 'subscribeByEpisodeKeys'
>;

type PersistReason = 'autosave' | 'manual' | 'admin_fix';

interface ClinicalDocumentUseCaseDependencies {
  clinicalDocumentPort?: ClinicalDocumentPort;
  writeAuditEvent?: WriteAuditEvent;
}

/** Audit context for a fail-closed clinical-document deletion. */
export interface DeleteClinicalDocumentAuditContext {
  /** Verified actor performing the deletion. Required: a fail-closed delete must not synthesize one. */
  deletedBy: string;
  episodeKey: string;
  templateId?: string;
  documentTitle?: string;
  patientRut?: string;
  recordDate?: string;
}

const appendVersionAudit = (
  record: ClinicalDocumentRecord,
  actor: ClinicalDocumentAuditActor,
  reason: ClinicalDocumentRecord['versionHistory'][number]['reason'],
  now: string
): ClinicalDocumentRecord => {
  const { currentVersion, versionHistory } = appendClinicalDocumentVersionHistory(
    record,
    actor,
    reason,
    now
  );
  return {
    ...record,
    currentVersion,
    versionHistory,
    audit: {
      ...record.audit,
      updatedAt: now,
      updatedBy: actor,
    },
  };
};

type CachedClinicalDocumentPresenceEntry = {
  status: string;
  episodeKey: string;
  patientRut?: string;
};

const arePresenceEntriesEqual = (
  left: readonly CachedClinicalDocumentPresenceEntry[],
  right: readonly CachedClinicalDocumentPresenceEntry[]
): boolean =>
  left.length === right.length &&
  left.every(
    (entry, index) =>
      entry.status === right[index]?.status &&
      entry.episodeKey === right[index]?.episodeKey &&
      entry.patientRut === right[index]?.patientRut
  );

const buildPresenceFiltersForEpisode = (episodeKey: string): QueryFilters => {
  const prefix = queryKeys.clinicalDocuments.presence;
  return {
    queryKey: prefix,
    predicate: query => query.queryKey.slice(prefix.length + 1).includes(episodeKey),
  };
};

// The census presence key contains the day followed by the episodes shown on it.
const refreshPresenceForEpisode = async (episodeKey: string) => {
  const filters = buildPresenceFiltersForEpisode(episodeKey);
  // An initial read may still carry the count from before the write.
  await queryClient.cancelQueries(filters);
  await queryClient.invalidateQueries(filters);
};

/**
 * Reconciles cached census document-presence badges with a confirmed live snapshot
 * from the clinical documents workspace without issuing an extra Firestore read.
 */
export const reconcileClinicalDocumentPresenceForEpisode = (
  episodeKey: string,
  records: ClinicalDocumentRecord[]
): void => {
  const normalizedEpisodeKey = episodeKey.trim();
  if (!normalizedEpisodeKey) return;

  const filters = buildPresenceFiltersForEpisode(normalizedEpisodeKey);
  const nextEntries: CachedClinicalDocumentPresenceEntry[] = records
    .filter(record => record.episodeKey === normalizedEpisodeKey)
    .map(record => ({
      status: record.status,
      episodeKey: record.episodeKey,
      patientRut: resolveClinicalDocumentPatientIdentifier(record),
    }));

  queryClient.setQueriesData<CachedClinicalDocumentPresenceEntry[]>(filters, current => {
    if (!Array.isArray(current)) return current;
    const existingForEpisode = current.filter(entry => entry.episodeKey === normalizedEpisodeKey);
    if (arePresenceEntriesEqual(existingForEpisode, nextEntries)) {
      return current;
    }
    return [...current.filter(entry => entry.episodeKey !== normalizedEpisodeKey), ...nextEntries];
  });
};

export const executeCreateClinicalDocumentDraft = async (
  record: ClinicalDocumentRecord,
  hospitalId: string,
  dependencies: ClinicalDocumentUseCaseDependencies = {}
): Promise<ApplicationOutcome<ClinicalDocumentRecord | null>> => {
  const clinicalDocumentPort = dependencies.clinicalDocumentPort || ClinicalDocumentRepository;
  try {
    const saved = await clinicalDocumentPort.createDraft(record, hospitalId);
    void refreshPresenceForEpisode(saved.episodeKey);
    return createApplicationSuccess(saved);
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'No se pudo crear el borrador clínico.',
      },
    ]);
  }
};

export const executeListClinicalDocumentsByEpisodeKeys = async (
  episodeKeys: string[],
  hospitalId?: string,
  dependencies: ClinicalDocumentUseCaseDependencies = {}
): Promise<ApplicationOutcome<ClinicalDocumentRecord[]>> => {
  const clinicalDocumentPort = dependencies.clinicalDocumentPort || ClinicalDocumentRepository;
  try {
    const documents = await clinicalDocumentPort.listByEpisodeKeys(episodeKeys, hospitalId);
    return createApplicationSuccess(documents);
  } catch (error) {
    return createApplicationFailed(
      [],
      [
        {
          kind: 'unknown',
          message:
            error instanceof Error ? error.message : 'No se pudieron cargar documentos clínicos.',
        },
      ]
    );
  }
};

export const subscribeClinicalDocumentsByEpisodeKeys = (
  episodeKeys: string[],
  callback: (documents: ClinicalDocumentRecord[], confirmed?: boolean) => void,
  hospitalId: string,
  dependencies: ClinicalDocumentUseCaseDependencies & { onError?: (error: Error) => void } = {}
): (() => void) => {
  const clinicalDocumentPort = dependencies.clinicalDocumentPort || ClinicalDocumentRepository;
  return clinicalDocumentPort.subscribeByEpisodeKeys(
    episodeKeys,
    (documents, confirmed) => {
      if (confirmed !== false && isFirestoreEnabled()) {
        for (const episodeKey of episodeKeys) {
          reconcileClinicalDocumentPresenceForEpisode(episodeKey, documents);
        }
      }
      callback(documents, confirmed);
    },
    hospitalId,
    dependencies.onError
  );
};

export const executePersistClinicalDocumentDraft = async (
  record: ClinicalDocumentRecord,
  hospitalId: string,
  actor: ClinicalDocumentAuditActor,
  reason: PersistReason,
  dependencies: ClinicalDocumentUseCaseDependencies = {}
): Promise<ApplicationOutcome<ClinicalDocumentRecord | null>> => {
  const clinicalDocumentPort = dependencies.clinicalDocumentPort || ClinicalDocumentRepository;
  try {
    const now = new Date().toISOString();
    const saved = await clinicalDocumentPort.saveDraft(
      appendVersionAudit(record, actor, reason, now),
      hospitalId
    );
    return createApplicationSuccess(saved);
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'No se pudo guardar el documento.',
      },
    ]);
  }
};

export const executeDeleteClinicalDocument = async (
  documentId: string,
  hospitalId: string,
  auditContext: DeleteClinicalDocumentAuditContext,
  dependencies: ClinicalDocumentUseCaseDependencies = {}
): Promise<ApplicationOutcome<null>> => {
  const clinicalDocumentPort = dependencies.clinicalDocumentPort || ClinicalDocumentRepository;
  const writeAuditEvent = dependencies.writeAuditEvent || (await loadExecuteWriteAuditEvent());

  // Fail closed: audit BEFORE deleting, so a clinical document is never removed without a guaranteed
  // audit trail (Ley 20.584). A failed audit (anonymous actor or write error) aborts the delete and
  // returns the failed outcome. (Residual: a delete that fails AFTER a successful audit leaves a
  // "phantom" audit — accepted vs. an unaudited delete.) See CLINICAL_MUTATION_AUDIT_POLICY in
  // src/tests/build/clinicalMutationAuditPolicyScript.test.ts.
  const auditOutcome = await writeAuditEvent({
    userId: auditContext.deletedBy,
    action: 'CLINICAL_DOCUMENT_DELETED',
    entityType: 'clinicalDocument',
    entityId: documentId,
    patientRut: auditContext.patientRut,
    recordDate: auditContext.recordDate,
    details: {
      documentId,
      templateId: auditContext.templateId,
      documentTitle: auditContext.documentTitle,
      patientRut: auditContext.patientRut,
    },
  });
  if (auditOutcome.status === 'failed') {
    return auditOutcome;
  }

  try {
    await clinicalDocumentPort.delete(documentId, hospitalId);
    void refreshPresenceForEpisode(auditContext.episodeKey);
    return createApplicationSuccess(null);
  } catch (error) {
    return createApplicationFailed(null, [
      {
        kind: 'unknown',
        message: error instanceof Error ? error.message : 'No se pudo eliminar el documento.',
      },
    ]);
  }
};
