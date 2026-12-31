import type { CudyrDailyExclusion } from './cudyrExclusion';
import type { CudyrHistoryObservation } from './cudyrHistory';
import type { CudyrCaptureReceipt } from './cudyrCapture';
import type { CudyrDischargeCorrection, CudyrDischargeAudit } from './cudyrDischarge';

export type CudyrReportGroup = 'media' | 'intermedia' | 'sin_grupo';
export type CudyrReportModality = 'hospitalizacion' | 'cuna' | 'cma' | 'uea' | 'desconocida';
export type CudyrReportEligibility = 'elegible' | 'no_elegible' | 'por_revisar';
export type CudyrReportStatus =
  | 'registrado'
  | 'sin_registro_observado'
  | 'fuente_no_disponible'
  | 'sin_captura'
  | 'captura_incompleta'
  | 'guardado_pendiente'
  | 'por_revisar';

export interface CudyrReportEvaluation {
  adjustmentReason?: string;
  adjustmentEvidence?: string;
  category: string;
  source: string;
  recordedAt: string;
  sourceEvaluationId: string;
  author: string;
  authorId: string;
  authorRole: string;
  dependencyScore?: number | null;
  riskScore?: number | null;
  observationId?: string;
  metadataWarning?: string;
  items?: Array<{ fieldId: string; label?: string; typeId?: number | null; value: string }>;
}

export interface CudyrReportMovement {
  clinicalEpisodeId: string;
  censusDate: string;
  id: string;
  section: string;
  bedId: string;
  bedName: string;
  service: string;
  modality: CudyrReportModality;
  date: string;
  time: string;
  recordedAt: string;
  source: string;
  lineageId: string;
  medicalEpicrisisStatus: string;
  nursingEpicrisisStatus: string;
  epicrisisRegisteredAt: string;
}

export interface CudyrBedHistoryEntry {
  key: string;
  bed: string;
  service: string;
  modality: CudyrReportModality;
  startAt: string;
  endAt: string;
  observedAt: string;
  status: 'observada' | 'finalizada' | 'anulada' | 'contradictoria';
}

/** Exactly one computable row per source episode and census day; unidentified legacy rows stay separate. */
export interface CudyrReportRow {
  verifiedContext?: {
    revision: number;
    reviewedAt: string;
    reviewedBy: string;
    reason: string;
    evidenceHashes: string[];
    applicationTimingBasis: 'recorded_time' | 'assumed_before_0800';
  };
  /** Derived from report generation time; an open application window is not a compliance failure. */
  applicationPending?: boolean;
  monthlyEvidence?: {
    reportId: string;
    sourceDate: string;
    checkedAt: string;
    sourceRow?: number;
    linkMethod?: 'episode_timeline';
    identityMatch?:
      'census_name_normalization' | 'episode_document_correction' | 'neonatal_provisional_match';
    sourcePatientName?: string;
    state: 'found' | 'absent' | 'conflict';
  };
  key: string;
  date: string;
  clinicalEpisodeId: string;
  /** Whether the unchanged server census contains the episode and can authorize a daily exception. */
  episodeInDailyCensus?: boolean;
  authorityDate: string;
  patientName: string;
  firstName: string;
  lastName: string;
  secondLastName: string;
  rut: string;
  documentType: string;
  documentManualOverride?: boolean;
  diagnosis: string;
  diagnosisCode: string;
  identitySource: string;
  identitySourceDate: string;
  admissionEvidenceConflict?: boolean;
  admissionDate: string;
  admissionTime: string;
  hospitalAdmissionAt?: string;
  hospitalStayAdmissionAt?: string;
  bedHistory?: CudyrBedHistoryEntry[];
  /** Precomputed from authoritative dailyRecords[authorityDate] before range slicing. */
  dischargeCorrectionEligible?: boolean;
  resolvedSystemDeparture?: boolean;
  hospitalAdmissionSource?: string;
  evaluationCapturedAt?: string;
  bedId: string;
  bedName: string;
  service: string;
  specialty: string;
  group: CudyrReportGroup;
  modality: CudyrReportModality;
  eligibility: CudyrReportEligibility;
  eligibilityReason: string;
  contextSource: string;
  referenceAt: string;
  cudyrStatus: CudyrReportStatus;
  evaluation: CudyrReportEvaluation | null;
  evaluationCount: number;
  lastCaptureAt: string;
  lastPersistedAt: string;
  captureActor: string;
  captureId: string;
  sourceRunId: string;
  dailyCudyrSavedAt: string;
  dailyCudyrSavedBy: string;
  medicalEpicrisisStatus: string;
  nursingEpicrisisStatus: string;
  epicrisisRegisteredAt: string;
  movements: CudyrReportMovement[];
  correction?: CudyrDischargeCorrection;
  exclusion?: CudyrDailyExclusion;
  warnings: string[];
}

export interface CudyrReportDayCoverage {
  documentaryReconstruction?: { date: string; reason: string; evidenceHashes: string[] };
  reconstructionApproval?: { approvedAt: string; approvedBy: string; reason: string };
  censusVerification?: {
    state: 'pending' | 'verified' | 'mismatch';
    reportId?: string;
    reportIds?: string[];
    matched?: number;
    nightShiftMatched?: number;
    resultBacked?: number;
    unlinkedResults?: number;
    missing: number;
    extra: number;
    reason: string;
  };
  recordVersion?: string;
  date: string;
  state: 'disponible' | 'sin_censo' | 'error';
  lastSyncedAt: string;
  runId: string;
}
export type CudyrDayLifecycleState = 'open' | 'pending' | 'conforme';

export type CudyrDayPendingReason =
  | 'missing_eloisa'
  | 'identity_conflict'
  | 'census_missing'
  | 'eligibility_review'
  | 'local_unsaved';

export interface CudyrDayStatusSummary {
  date: string;
  revision?: number;
  fingerprint?: string;
  /** R11-10: SHA-256 of client-visible day content (rows, coverage, archive, exclusions, issues). */
  contentDigest?: string;
  state: CudyrDayLifecycleState;
  reason?: CudyrDayPendingReason;
  archiveState: 'open' | 'pending' | 'complete';
  censusAccepted: boolean;
  approvable: boolean;
  needsEloisa: boolean;
  eligible: number;
  categorized: number;
  review: number;
  excluded: number;
  dirty?: boolean;
  recordVersion?: string;
  approved?: {
    approvedAt: string;
    approvedBy: string;
    reason: string;
  };
}

export interface CudyrArchivedDayCoverage {
  date: string;
  state: 'complete' | 'pending' | 'open';
  reason: string;
  censusState?: 'pending' | 'verified' | 'mismatch';
}

export interface CudyrReportDataset {
  /** Transport/read completeness; independent of clinical reconciliation warnings. */
  readIncomplete?: boolean;
  /** Display-only Firebase copy; never a verification or export authority. */
  readViewSnapshot?: string;
  officialSnapshot?: { version: string; savedAt: string; packed?: string };
  /** Policy v3 server-materialized projection metadata (omitted on legacy v1/v2 datasets). */
  policyVersion?: 2 | 3;
  monthRevision?: number;
  /** Per-month revisions retained on combined cross-month Policy v3 projections. */
  monthRevisions?: Record<string, number>;
  /** Documentary verified-context revision bound to this materialized projection. */
  reviewRevision?: number;
  dayStatuses?: Record<string, CudyrDayStatusSummary>;
  archivedCoverage?: CudyrArchivedDayCoverage[];
  /** Whether full audit evidence (observations/captures/corrections/audit) was hydrated. */
  fullEvidenceLoaded?: boolean;
  /** True when ephemeral author-local offline pending overlay was applied (never cache!). */
  localPendingApplied?: boolean;
  /** R6-16: Officially closed YYYY-MM months inside a multi-month range protected from local pending overlays. */
  officialMonths?: string[];
  /** R12-13: Official snapshot version per YYYY-MM inside a multi-month range for stale-hook invalidation. */
  officialMonthVersions?: Record<string, string>;
  /** Month-scoped issues persisted separately from day-scoped issues. */
  monthIssues?: string[];
  /** Day-scoped issues preserved across incremental merges. */
  dayIssues?: Record<string, string[]>;
  loadedAt?: string;
  schemaVersion: 1;
  from: string;
  to: string;
  generatedAt: string;
  rows: CudyrReportRow[];
  observations: CudyrHistoryObservation[];
  captures: CudyrCaptureReceipt[];
  corrections: CudyrDischargeCorrection[];
  dischargeAudit: CudyrDischargeAudit[];
  exclusions?: CudyrDailyExclusion[];
  coverage: CudyrReportDayCoverage[];
  issues: string[];
}

export interface CudyrReportTotals {
  rows: number;
  eligible: number;
  categorized: number;
  withoutConfirmedResult: number;
  excluded: number;
  review: number;
  categories: Record<string, { media: number; intermedia: number }>;
}
