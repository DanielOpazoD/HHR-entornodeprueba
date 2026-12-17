/** Persisted, privacy-safe evidence for one user-initiated Eloísa synchronization. */

export const MAX_RAYEN_SYNC_HISTORY = 8;
export const MAX_RAYEN_STAFFING_BOUNDARY_EVIDENCE = 40;
export const MAX_RAYEN_STRUCTURAL_REVIEW_ISSUES = 12;

export type RayenSyncStatus = 'applied' | 'complete' | 'partial' | 'failed';

/**
 * Reason why one attempt demanded human review regardless of the global policy.
 *
 * `day_bootstrap`: the census did not exist and Eloísa itself created it. The first import of a
 * brand-new day is the one that decides the whole occupancy, so it is never applied unattended.
 *
 * An attempt-scoped requirement only tightens the global policy; it never relaxes it. It is
 * recorded next to the policy so history can explain why an `auto` policy still opened a review
 * instead of rewriting the policy that was actually in force.
 */
export type RayenSyncReviewRequirement = 'day_bootstrap';

/** Immutable global import policy captured when a synchronization starts. */
export interface RayenSyncPolicy {
  mode: 'preview' | 'auto';
  /** Absent only on synchronization events created before the global clinical policy existed. */
  clinicalBatchMode?: 'off' | 'shadow' | 'enforced';
  revision: number;
}

export type RayenExtensionEndpointStatus = 'ready' | 'missing' | 'stale';

export const RAYEN_SYNC_ISSUE_SOURCES = [
  'census',
  'devices',
  'scales',
  'vitals',
  'fluid_balance',
  'staffing',
  'cudyr',
  'bed_history',
  'patch',
] as const;
export type RayenSyncIssueSource = (typeof RAYEN_SYNC_ISSUE_SOURCES)[number];

export const RAYEN_SYNC_ISSUE_REASONS = [
  'concurrent_write',
  'source_unavailable',
  'source_timeout',
  'historical_archive_failed',
  'historical_census_write_failed',
  'structural_conflict',
  'sync_already_running',
  'record_load_failed',
  'write_failed',
  'unexpected',
] as const;
export type RayenSyncIssueReason = (typeof RAYEN_SYNC_ISSUE_REASONS)[number];

export const CLINICAL_READ_ERROR_CODES = [
  'episode_not_authorized',
  'maternal_run_mismatch',
  'session_required',
  'permission_denied',
  'source_timeout',
  'source_unavailable',
  'invalid_request',
  'invalid_response',
  'unexpected',
  // Which guard refused a clinical batch before it reached the server (write_failed only).
  'batch_field_changed',
  'batch_episode_changed',
  'batch_bed_mixed',
  'batch_too_large',
  'batch_cudyr_changed',
  'session_changed',
] as const;
export type ClinicalReadErrorCode = (typeof CLINICAL_READ_ERROR_CODES)[number];

export const RAYEN_SYNC_STRUCTURAL_ISSUE_REASONS = [
  'unconfirmed-principal-bed',
  'principal-bed-collision',
  'cma-physical-bed-collision',
  'occupied-local-bed',
  'historical-reconstruction',
  'previous-census-continuity',
  'historical-admission-evidence',
  'unverified-report-row',
  'episode-less-report-row',
  'report-predates-admission',
  'crib-conflict-blocks-discharge',
  'admission-date-policy',
  'structural-write-rejected',
  'unclassified',
] as const;
export type RayenSyncStructuralIssueReason = (typeof RAYEN_SYNC_STRUCTURAL_ISSUE_REASONS)[number];

/**
 * Telemetry key for how many issues of one source ended with one cause, e.g.
 * `patch:batch_field_changed`. The cause is the read/write code when known, otherwise the issue
 * reason. Both halves are closed enums, so the privacy layer can allowlist every possible key.
 */
export type RayenSyncIssueCauseKey =
  | `${RayenSyncIssueSource}:${ClinicalReadErrorCode | RayenSyncIssueReason}`
  | `structural:${RayenSyncStructuralIssueReason}`;

export const rayenSyncIssueCauseKey = (
  source: RayenSyncIssueSource,
  cause: ClinicalReadErrorCode | RayenSyncIssueReason
): RayenSyncIssueCauseKey => `${source}:${cause}`;

export const RAYEN_SYNC_ISSUE_CAUSE_KEYS: readonly RayenSyncIssueCauseKey[] =
  /* @__PURE__ */ (() => [
    ...RAYEN_SYNC_STRUCTURAL_ISSUE_REASONS.map(reason => `structural:${reason}` as const),
    ...RAYEN_SYNC_ISSUE_SOURCES.flatMap(source =>
      [...new Set([...CLINICAL_READ_ERROR_CODES, ...RAYEN_SYNC_ISSUE_REASONS])].map(cause =>
        rayenSyncIssueCauseKey(source, cause)
      )
    ),
  ])();

export const CUDYR_RECOVERY_KINDS = [
  'read_failed',
  'attribution_unreliable',
  'documentary_inconclusive',
  'archive_unconfirmed',
] as const;
export type CudyrRecoveryDetail = {
  kind: (typeof CUDYR_RECOVERY_KINDS)[number];
  targetDate: string | null;
};

/** Clinical case displayed only in the protected census history and explicitly copied clinical diagnostics. */
export interface RayenSyncCaseContext {
  patientName: string;
  censusDate: string;
  bedId: string;
  isClinicalCrib?: boolean;
}

/** Case evidence captured at the attempt, exported only by an explicit user copy. */
export interface RayenSyncDiagnosticContext {
  patientName?: string;
  document?: string;
  clinicalEpisodeId?: string;
  bedId?: string;
  censusDate?: string;
  detail?: string;
  sourceTimestamp?: string;
  sourceClinicalDay?: string;
  /** Hospital clock time (HH:mm) the source row was read at, next to its clinical day. */
  sourceClinicalTime?: string;
  source?: string;
}

/** Structured diagnostic; optional clinical context is separate from the technical code. */
export interface RayenSyncStructuralIssue {
  /** Identifies the local occupancy at capture, distinct from the incoming episode. */
  occupancyKey?: string;
  diagnostic?: RayenSyncDiagnosticContext;
  bedId: string | null;
  reason: RayenSyncStructuralIssueReason;
  caseContext?: RayenSyncCaseContext;
}

/** Sanitized patient-scoped diagnostic. Raw Eloísa/Firestore errors are never persisted. */
export interface RayenSyncCoverageIssue {
  deviceConflict?: { evidence: string; summary: string };
  cudyrRecovery?: CudyrRecoveryDetail;
  diagnostic?: RayenSyncDiagnosticContext;
  bedId: string;
  source: RayenSyncIssueSource;
  reason: RayenSyncIssueReason;
  /** Why the source could not be read, as a code: the raw message is never persisted. */
  cause?: ClinicalReadErrorCode;
}

/**
 * Única fuente de las causas de fallo de una corrida: el esquema Zod del
 * historial deriva su enum de ESTA tupla. Mantenerlas en dos listas hizo que
 * las causas de #294 (`apply_unauthorized`, `apply_conflict`) existieran para
 * TypeScript pero no para Zod, y un registro con una de ellas perdía todo su
 * historial al releerse (visto el 02-09).
 */
export const RAYEN_SYNC_FAILURE_REASONS = [
  'extension_unavailable',
  'extension_incompatible',
  'ficha_medico_unavailable',
  /** Lector incompatible o bloqueado; los historiales antiguos también agruparon fallos de red. */
  'ficha_medico_stale',
  'gestion_camas_unavailable',
  'snapshot_timeout',
  'snapshot_network_error',
  'snapshot_error',
  'apply_failed',
  /** El guardado fue rechazado por permisos: la sesión perdió su rol, no es un fallo del servidor. */
  'apply_unauthorized',
  /** Otro escritor cambió el censo durante la aplicación. */
  'apply_conflict',
] as const;

export type RayenSyncFailureReason = (typeof RAYEN_SYNC_FAILURE_REASONS)[number];

/**
 * Which check of the Eloísa capture failed, so a failed run explains itself in telemetry. Bounded
 * codes derived from the extension's message; the message itself is never kept.
 */
export const RAYEN_CAPTURE_FAILURE_CHECKS = [
  'capture_no_answer',
  'ficha_relay_timeout',
  /** A Ficha Médico census read failed at network level. */
  'ficha_network',
  /** Ficha Médico declined to read: a network failure in the last two minutes blocks its reads. */
  'ficha_read_blocked',
  'ficha_after_capture',
  'gc_after_capture',
  'gc_tab_unresponsive',
  'gc_tab_outdated',
  'gc_session_missing',
  'gc_session_expired',
  'gc_session_changed',
  'gc_report_failed',
  'other',
] as const;

export type RayenCaptureFailureCheck = (typeof RAYEN_CAPTURE_FAILURE_CHECKS)[number];

/** Causas que puede producir la etapa de aplicación (las demás son de captura). */
export type RayenApplyFailureReason = Extract<RayenSyncFailureReason, `apply_${string}`>;

export interface RayenSyncCoverage {
  /** Patients eligible for the clinical enrichment pass. */
  total: number;
  /** Patients whose technical pass finished without a patient-scoped error. */
  completed: number;
  /** Patients with at least one patient-scoped error. */
  errors: number;
  /** Total source/patch errors, including global source failures. */
  sourceErrors: number;
  /** Actionable, privacy-safe diagnostics for recent synchronization runs. */
  issues?: RayenSyncCoverageIssue[];
  /** Aggregate-only incremental evidence. No patient, professional or clinical values are stored. */
  incremental?: {
    received: number;
    newFacts: number;
    duplicates: number;
    corrections: number;
    patientWrites: number;
    historySnapshots: number;
    clinicalTargets?: number;
    checkpointOnlyTargets?: number;
    batch?: {
      mode: 'shadow' | 'enforced';
      parity: 'matched' | 'mismatch' | 'unavailable';
      clinicalTargets: number;
      checkpointOnlyTargets: number;
      checkpointTargets: number;
      requestedFields: number;
      backendTargets?: number;
      backendFields?: number;
    };
  };
  completedAt: string;
}

export interface RayenSyncChanges {
  admissions: number;
  updates: number;
  moves: number;
  discharges: number;
  unchanged: number;
}

export type RayenStaffingSection = 'nurse_day' | 'nurse_night' | 'tens_day' | 'tens_night';

export interface RayenStaffingBoundaryExclusion {
  section: RayenStaffingSection;
  name: string;
  role: string;
  recordedAt: string;
  source:
    'evolution' | 'shift-change' | 'evaluation-scale' | 'medication-administration' | 'vital-signs';
  boundary: 'day_start' | 'night_start' | 'night_end';
}

/** Privacy-safe explanation for a staffing proposal that HHR deliberately did not auto-apply. */
export interface RayenSyncStaffingObservation {
  ambiguousSections: RayenStaffingSection[];
  ignoredBoundaryRecords: number;
  /** Concrete evidence behind the aggregate counter; absent on legacy synchronization events. */
  ignoredBoundaryEvidence?: RayenStaffingBoundaryExclusion[];
}

export interface RayenSyncSource {
  extensionVersion?: string;
  protocolVersion?: number;
  fichaMedico?: RayenExtensionEndpointStatus;
  gestionCamas?: RayenExtensionEndpointStatus;
}

/** Aggregate physician-source evidence. Names and stable practitioner ids are never persisted. */
export interface RayenTreatingPhysicianSourceQuality {
  encounters: number;
  catalogEntries: number;
  assignedEncounters: number;
  sourceResolvedNames: number;
  plannedResolvedNames: number;
}

export type RayenClinicalPersistenceScope = 'current' | 'historical';

/** Aggregate-only authority-call evidence. It never contains record or patient identifiers. */
export interface RayenClinicalPersistenceTrace {
  callableAttempts: number;
  clientRetries: number;
  transactionRetries: number;
}

/** Aggregate-only performance evidence. It must never contain patient or clinical identifiers. */
export interface RayenSyncPerformance {
  stagesMs: Partial<{
    preflight: number;
    dualCapture: number;
    captureHealthBefore: number;
    captureFichaMedico: number;
    fichaContext: number;
    fichaListsAndCatalog: number;
    fichaPatientReads: number;
    fichaDiagnosisCoding: number;
    captureGestionCamas: number;
    captureHealthAfter: number;
    reconciliation: number;
    historicalEvidence: number;
    reviewWait: number;
    structuralPersistence: number;
    clinicalReads: number;
    writeQueueWait: number;
    persistence: number;
    currentClinicalPersistence: number;
    historicalCudyrPersistence: number;
    /** After the clinical save: the wait until the run can close (staff registry, CUDYR archive). */
    closeWait: number;
    staffRegistration: number;
    /** Permanent CUDYR archive, wall time; it starts with the reads and runs beside the save. */
    cudyrArchive: number;
    /** Summed over the archive's parallel lanes. */
    cudyrArchivePlacementReads: number;
    cudyrArchiveWrites: number;
  }>;
  counters: {
    requests: number;
    cacheHits: number;
    patches: number;
    retries: number;
    timeouts: number;
    /** CUDYR proposals intentionally omitted because an administrative correction owns the value. */
    administrativeOverridesPreserved?: number;
  };
  sourceQuality?: {
    treatingPhysicians?: RayenTreatingPhysicianSourceQuality;
  };
  /** Counts authority calls and retries independently for current and historical writes. */
  persistenceTrace?: Partial<Record<RayenClinicalPersistenceScope, RayenClinicalPersistenceTrace>>;
  /** Aggregate coordination evidence; never includes dates, beds or episode identifiers. */
  coordination?: {
    target?: 'current' | 'historical';
    structuralReplans: number;
    confirmedEpisodes: number;
    omittedEpisodes: number;
    clinicalRetries: number;
  };
}

export interface RayenSyncPerformanceDelta {
  stagesMs?: RayenSyncPerformance['stagesMs'];
  counters?: Partial<RayenSyncPerformance['counters']>;
  sourceQuality?: RayenSyncPerformance['sourceQuality'];
  persistenceTrace?: RayenSyncPerformance['persistenceTrace'];
  coordination?: Partial<NonNullable<RayenSyncPerformance['coordination']>>;
}

/** Structural evidence retained when clinical enrichment can still complete. */
export interface RayenSyncStructuralReviewEvidence {
  /** Explicit proof that the structural census reached an authoritative confirmed handoff. */
  /** Source capture explicitly declared a complete census for this exact run. */
  snapshotComplete?: boolean;
  structureConfirmed?: boolean;
  historicalCorrectionsPending: boolean;
  historicalCorrectionsRequireFreshCapture: boolean;
  isolatedConflicts: number;
  /** Bed-only traceability for optional D-1 backfills that were safely omitted. */
  deferredHistoricalAdmissionBedIds?: string[];
  /** Questions for the shift. These never count as clinical coverage failures. */
  movementChecks?: { bedId: string; occupancyKey: string; reportedBedId?: string }[];
  /** Bed and reason category for recent runs; absent on legacy events. */
  issues?: RayenSyncStructuralIssue[];
}

export interface RayenSyncEvent {
  /** Stable run id. Updating a run replaces this event instead of appending a duplicate. */
  id: string;
  /** Daily record that owns this run; absent only on events created before schema v2. */
  sourceDate?: string;
  startedAt: string;
  completedAt?: string;
  by: string;
  status: RayenSyncStatus;
  coverage?: RayenSyncCoverage;
  changes?: RayenSyncChanges;
  source?: RayenSyncSource;
  policy?: RayenSyncPolicy;
  /** Attempt-scoped review demand; absent when the global policy alone governed the run. */
  reviewRequirement?: RayenSyncReviewRequirement;
  staffingObservation?: RayenSyncStaffingObservation;
  /** Structural review facts kept separate from clinical coverage with attempt-scoped case evidence. */
  structuralReview?: RayenSyncStructuralReviewEvidence;
  /** Technical aggregate shown only in synchronization history and diagnostics. */
  performance?: RayenSyncPerformance;
  /** Sanitized operational category; never a raw extension/server error. */
  failureReason?: RayenSyncFailureReason;
}

/** Merge append-only audit evidence against the freshest record without losing concurrent runs. */
export const mergeRayenSyncHistory = (
  current: RayenSyncEvent[] | null | undefined,
  incoming: RayenSyncEvent[] | null | undefined
): RayenSyncEvent[] => {
  const byId = new Map((current ?? []).map(event => [event.id, event]));
  for (const event of incoming ?? []) byId.set(event.id, event);
  return Array.from(byId.values())
    .sort((left, right) => right.startedAt.localeCompare(left.startedAt))
    .slice(0, MAX_RAYEN_SYNC_HISTORY);
};

/** Backward-compatible projection of the latest successfully applied Eloísa sync. */
export interface RayenSyncMeta {
  at: string;
  by: string;
  runId?: string;
  status?: Exclude<RayenSyncStatus, 'failed'>;
  coverage?: RayenSyncCoverage;
  changes?: RayenSyncChanges;
  source?: RayenSyncSource;
  staffingObservation?: RayenSyncStaffingObservation;
}

export interface RayenBedCollisionResolutionReceipt {
  id: string;
  selectedEpisodeId: string;
  otherEpisodeId: string;
  otherDisposition:
    { kind: 'move'; targetBedId: string } | { kind: 'discharge' | 'transfer' | 'remove' };
}

/** A user's verification of this day's evidence, separate from the import result. */
export type RayenReviewAnswer = {
  runId?: string;
  day: string;
  at: string;
  by: string;
  actorId: string;
  summary: string;
};

export type RayenManualReview = {
  validThrough?: string;
  ownerKey?: string;
  summary?: string;
  previous?: RayenReviewAnswer[];
  episode: string;
  day: string;
  at: string;
  by: string;
  actorId: string;
  evidence: string;
  runId: string;
};
