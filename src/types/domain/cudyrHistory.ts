import type { CudyrSourcePlacement } from './cudyrPlacement';

export interface CudyrCapturePart {
  id: string;
  clinicalEpisodeId: string;
  sourceRunId: string;
  /** Time HHR received the source response, distinct from the CUDYR authoring time. */
  observedAt: string;
  status: 'observed' | 'not_observed' | 'unavailable' | 'legacy_extension';
  metadataStatus: 'complete' | 'partial' | 'unknown';
  part: number;
  totalParts: number;
  totalEvaluations: number;
  /** Bed-assignment source intervals observed in the same response, including stale mappings. */
  sourcePlacements?: CudyrSourcePlacement[];
}

/** An observed source version, not a selected daily result or evidence of clinical eligibility. */
export interface CudyrSourceEvaluation {
  clinicalEpisodeId: string;
  sourceEvaluationId: string;
  source: 'gestion_camas';
  recordedAt: string;
  category: string;
  authorId?: string;
  author?: string;
  authorRoleId?: string;
  authorRole?: string;
  /** Opaque source token: never interpret it as a modification date or ordering number. */
  sourceVersion?: string;
  isDeleted?: boolean;
  dependencyScore?: number | null;
  riskScore?: number | null;
  items?: Array<{ fieldId: string; label?: string; typeId?: number | null; value: string }>;
}

export interface ArchiveCudyrHistoryRequest {
  schemaVersion: 1;
  authorityDate: string;
  runId: string;
  evaluations: CudyrSourceEvaluation[];
  capture?: CudyrCapturePart;
}

export interface CudyrArchiveLocalContext {
  /** R13-02: Local-only movement-affected range captured from DailyRecord when queueing. */
  contextCaptured: true;
  contextAffectedRange: { from: string; to: string } | null;
}

export interface CudyrArchiveOutboxPayload {
  id: string;
  request: ArchiveCudyrHistoryRequest;
  contextCaptured?: boolean;
  contextAffectedRange?: { from: string; to: string } | null;
}

export interface ArchiveCudyrHistoryResult {
  success: true;
  persisted: true;
  captureReceiptId?: string;
  results: Array<{ id: string; eventKey: string; status: 'recorded' | 'already-recorded' }>;
}

export interface CudyrHistoryObservation {
  schemaVersion: 1;
  id: string;
  /** Groups revisions of one source evaluation; counting observations would overcount CUDYR. */
  eventKey: string;
  evaluation: CudyrSourceEvaluation;
  censusDate: string;
  attributionRule: 'hhr-night-v1';
  firstCapturedAt: string;
  firstCapturedBy: string;
  lastVerifiedAt: string;
  firstCaptureRunId: string;
  lastVerifiedRunId: string;
  captureCensusDate: string;
  /** Authoritative HHR contexts at first capture, not the bed at the time of evaluation. */
  captureContexts: Array<{
    clinicalEpisodeId: string;
    section: 'census' | 'crib' | 'discharges' | 'transfers' | 'cma';
    bedId: string;
    patientName?: string;
    firstName?: string;
    lastName?: string;
    secondLastName?: string;
    rut?: string;
    documentType?: string;
    pathology?: string;
    cie10Code?: string;
    admissionDate?: string;
    admissionTime?: string;
    bedName?: string;
    bedMode?: string;
    location?: string;
    specialty?: string;
    movementId?: string;
    movementDate?: string;
    movementTime?: string;
    movementRecordedAt?: string;
    movementSource?: string;
    movementRunId?: string;
    movementLineageId?: string;
    medicalEpicrisisStatus?: string;
    nursingEpicrisisStatus?: string;
    epicrisisRegisteredAt?: string;
  }>;
}

export interface CudyrHistoryCursor {
  date: string;
  id: string;
}
export interface ReadCudyrHistoryRequest {
  from: string;
  to: string;
  limit?: number;
  cursor?: CudyrHistoryCursor;
}
export interface ReadCudyrHistoryResult {
  observations: CudyrHistoryObservation[];
  nextCursor: CudyrHistoryCursor | null;
}

export interface CudyrCensusSource {
  date: string;
  patients: Array<{ name: string; discharged: boolean; transferred: boolean; deceased: boolean }>;
}

export interface ArchivedCudyrCensus {
  id: string;
  date: string;
  source: CudyrCensusSource;
  observedAt: string;
  importedAt: string;
}
