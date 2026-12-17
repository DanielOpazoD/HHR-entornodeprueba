import type { RayenOwnedClinicalField as RayenClinicalEnrichmentField } from '@/types/domain/rayenClinicalFields';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { invokeSantiagoCallable } from '@/services/firebase-runtime/santiagoCallableRouter';
import { withClientRuntimeContractVersion } from '@/services/storage/clinicalAuthorityClientVersion';
import { RAYEN_OWNED_CLINICAL_FIELDS } from '@/types/domain/rayenClinicalFields';

export const RAYEN_CLINICAL_ENRICHMENT_FIELDS = RAYEN_OWNED_CLINICAL_FIELDS;

export const RAYEN_CLINICAL_ENRICHMENT_MAX_BATCH_BYTES = 500_000;
export const RAYEN_CLINICAL_ENRICHMENT_MAX_TARGETS = 32;
export const RAYEN_CLINICAL_ENRICHMENT_TIMEOUT_MS = 20_000;
export const RAYEN_CLINICAL_ENRICHMENT_FIELD_CONTRACT_VERSION = 2 as const;

export const RAYEN_DOCUMENTARY_CUDYR_FIELD_CONTRACT_VERSION = 3 as const;

export interface RayenClinicalEnrichmentTarget {
  bedId: string;
  clinicalEpisodeId: string;
  clinicalCrib?: true;
  fields: Partial<Record<RayenClinicalEnrichmentField, unknown>>;
}

export interface RayenClinicalCheckpointTarget {
  bedId: string;
  clinicalEpisodeId: string;
  clinicalCrib?: true;
  checkpoint: unknown;
}

export interface RayenClinicalEnrichmentBatchPayload {
  date: string;
  /** Daily record that contains the server-confirmed synchronization event. */
  authorityDate: string;
  runId: string;
  mutationId: string;
  expectedLastUpdated: string;
  baseRevision?: number;
  fieldContractVersion:
    | typeof RAYEN_CLINICAL_ENRICHMENT_FIELD_CONTRACT_VERSION
    | typeof RAYEN_DOCUMENTARY_CUDYR_FIELD_CONTRACT_VERSION;
  mode: 'enforced';
  patches: RayenClinicalEnrichmentTarget[];
  checkpoints?: RayenClinicalCheckpointTarget[];
}

export interface RayenClinicalEnrichmentBatchResponse {
  success: boolean;
  date: string;
  mode: 'enforced';
  authorityStatus: 'ok' | 'idempotent';
  revision?: number;
  targetCount: number;
  fieldCount: number;
  clinicalTargetCount?: number;
  checkpointTargetCount?: number;
  checkpointOnlyTargetCount?: number;
  resultParity?: 'matched' | 'mismatch';
  patientWrites?: number;
  historySnapshots?: number;
  targetScope?: 'current' | 'historical';
  transactionAttempts?: number;
  transactionRetries?: number;
  /** Optional numeric server phases. Older deployed callables omit these measurements. */
  serverTimingsMs?: {
    authorizationMs?: number;
    transactionMs?: number;
    telemetryMs?: number;
    handlerMs?: number;
  };
  /** Aggregate across transaction attempts. No clinical fields or document identifiers. */
  transactionTimingsMs?: {
    callbackMs: number;
    documentReadMs: number;
    specialtyAuditMs: number;
    otherCallbackMs: number;
    outsideCallbackMs: number;
  };
}

const SANTIAGO_CALLABLE_NAME = 'applyRayenClinicalEnrichmentBatchSantiago';

// Only suppress speculative traffic in this session. Every real save goes to the server.
let recentlyReady = () => false;

const invokeBatch = async <T extends { success?: boolean; warmed?: boolean }>(
  payload: RayenClinicalEnrichmentBatchPayload | { warmup: true }
): Promise<T> => {
  const { check, isCurrent } = guardAuthoringSession();
  const response = await invokeSantiagoCallable<typeof payload, T>(payload, {
    name: SANTIAGO_CALLABLE_NAME,
    timeoutMs: RAYEN_CLINICAL_ENRICHMENT_TIMEOUT_MS,
    checkSession: check,
  });
  if (response?.warmed || response?.success) {
    const until = performance.now() + 60_000;
    recentlyReady = () => performance.now() < until && isCurrent();
  }
  return response;
};

export const callRayenClinicalEnrichmentBatch = (
  payload: RayenClinicalEnrichmentBatchPayload
): Promise<RayenClinicalEnrichmentBatchResponse> =>
  invokeBatch<RayenClinicalEnrichmentBatchResponse>(withClientRuntimeContractVersion(payload));

/** Open the server instance and Firestore connection during capture without sending patient data. */
export const warmRayenClinicalEnrichmentBatch = async (): Promise<void> => {
  try {
    if (!recentlyReady()) await invokeBatch({ warmup: true });
  } catch {
    // Expected when signed out, offline or on a server without the warm-up; the save is unaffected.
  }
};
