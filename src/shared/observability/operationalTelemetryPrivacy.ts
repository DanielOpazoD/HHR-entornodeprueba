/**
 * Shared privacy sanitizer for operational telemetry.
 *
 * Operational telemetry describes the system, never a patient. This module is the single place that
 * decides what may leave the device: the external adapter runs it BEFORE dispatching a beacon and
 * the ingest policy runs it AGAIN after schema validation, so a hand-crafted POST to the public
 * endpoint is held to exactly the same rules as the app itself. The rule is allowlist-only:
 *  - `operation` must be a known literal; anything else collapses to `other_operation`. The event
 *    is never rejected for an unknown name, so a failed signal is preserved rather than lost.
 *  - `issues` become stable codes. Raw `Error.message` is discarded, never clipped and forwarded.
 *  - `context` keeps a finite list of bounded numeric keys plus a few closed string/boolean enums
 *    and the extension version/build, bounded by their exact shape.
 *  - identifiers (`runId`, `userId`, `documentId`, `bedId`, …) and every unknown key are dropped
 *    and only counted, never echoed back.
 *
 * Operation names are the complete list in `operationalTelemetryOperations`, enforced by the
 * recorders' types. The context allowlists are the current hot set of real producers, not an
 * exhaustive catalog: an unknown key is dropped and counted instead of leaking.
 * Browser-safe by construction: no `Buffer`, no `crypto`, no Node built-ins, no dependencies.
 */

import {
  RAYEN_CAPTURE_FAILURE_CHECKS,
  RAYEN_SYNC_FAILURE_REASONS,
  RAYEN_SYNC_ISSUE_CAUSE_KEYS,
  RAYEN_SYNC_ISSUE_REASONS,
} from '@/types/domain/rayenSync';
import { SYNC_TASK_ORIGINS } from '@/shared/contracts/syncDomainContracts';
import { OPERATIONAL_TELEMETRY_OPERATIONS } from './operationalTelemetryOperations';

const ERROR_SOURCE_BY_CONTEXT_TYPE: Record<string, string> = {
  unhandledrejection: 'unhandled_rejection',
  error: 'uncaught_error',
};
const RENDER_CRASH_PREFIX = 'React Error Boundary:';
/** `Uncaught TypeError: …`, `Unhandled Promise Rejection: TypeError: …` or a render crash. */
const ERROR_CLASS_IN_MESSAGE =
  /^(?:Uncaught |Unhandled Promise Rejection: |React Error Boundary: )?([A-Z]\w*Error)\b/;

const errorText = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

const errorRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const withErrorServiceCause = (rawContext: unknown, rawIssues: unknown): unknown => {
  const context = errorRecord(rawContext);
  if (context.errorSource) return rawContext;
  const message = errorText(Array.isArray(rawIssues) ? rawIssues[0] : undefined) ?? '';
  const reason = errorRecord(context.reason);
  const errorName =
    errorText(context.errorName) ??
    errorText(reason.name) ??
    ERROR_CLASS_IN_MESSAGE.exec(message)?.[1];
  const errorCode =
    errorText(context.errorCode) ?? errorText(context.firebaseCode) ?? errorText(reason.code);
  return {
    ...context,
    errorSource: message.startsWith(RENDER_CRASH_PREFIX)
      ? 'render_crash'
      : (ERROR_SOURCE_BY_CONTEXT_TYPE[errorText(context.type) ?? ''] ?? 'logged'),
    ...(errorName ? { errorName } : {}),
    ...(errorCode ? { errorCode } : {}),
  };
};

/** Allowlists are written as whitespace separated literals to stay readable and compact. */
const tokens = (raw: string): string[] => raw.split(/\s+/).filter(Boolean);

export const OPERATIONAL_TELEMETRY_CATEGORIES = [
  'auth',
  'daily_record',
  'firestore',
  'sync',
  'indexeddb',
  'integration',
  'export',
  'backup',
  'reminders',
  'transfers',
  'clinical_document',
  'create_day',
  'handoff',
  'prescription',
] as const;
export type OperationalTelemetryPrivacyCategory = (typeof OPERATIONAL_TELEMETRY_CATEGORIES)[number];

export const OPERATIONAL_TELEMETRY_STATUSES = ['success', 'partial', 'degraded', 'failed'] as const;
export type OperationalTelemetryPrivacyStatus = (typeof OPERATIONAL_TELEMETRY_STATUSES)[number];

const RUNTIME_STATES = tokens('retryable recoverable degraded blocked unauthorized');
const OTHER_ERROR_NAME = 'other_error';

/** Every operation outside the allowlist reports under this name. */
export const OPERATIONAL_TELEMETRY_FALLBACK_OPERATION = 'other_operation';
export const OPERATIONAL_TELEMETRY_UNCLASSIFIED_ISSUE = 'unclassified_issue';
/** Dropped keys are counted with an opaque token; a rejected key name is untrusted input itself. */
export const OPERATIONAL_TELEMETRY_DROPPED_KEY_TOKEN = 'dropped';
export const OPERATIONAL_TELEMETRY_MAX_CONTEXT_KEYS = 20;
export const OPERATIONAL_TELEMETRY_MAX_ISSUES = 10;

export const OPERATIONAL_TELEMETRY_ISSUE_CODES = [
  'timeout_issue',
  'auth_issue',
  'unavailable_issue',
  'schema_issue',
  'persistence_issue',
  'application_issue',
  OPERATIONAL_TELEMETRY_UNCLASSIFIED_ISSUE,
] as const;
export type OperationalTelemetryIssueCode = (typeof OPERATIONAL_TELEMETRY_ISSUE_CODES)[number];

/** The sync notices a save or an update can show, as `daily_record_sync_notice` reports them. */
export const OPERATIONAL_TELEMETRY_SYNC_NOTICE_KINDS = [
  'blocked',
  'pending_sync',
  'pending_review',
  'auto_merged',
  'not_saved',
  'unrecoverable',
  'local_only',
] as const;

// The generic bucket itself is accepted so that sanitizing stays idempotent.
const ALLOWED_OPERATIONS = new Set<string>([
  ...OPERATIONAL_TELEMETRY_OPERATIONS,
  OPERATIONAL_TELEMETRY_FALLBACK_OPERATION,
]);
/** Ordered: the first match wins, so a timeout inside a write is reported as a timeout. */
const ISSUE_PATTERNS: ReadonlyArray<readonly [RegExp, OperationalTelemetryIssueCode]> = [
  [/timeout|timed?[ _-]?out|deadline|abort|super[oó] los|tiempo de espera/i, 'timeout_issue'],
  [/auth|unauthori|permission|forbidden|denied|token|credential|sesi[oó]n/i, 'auth_issue'],
  [/unavailable|offline|network|connect|conexi|no disponible|50[234]/i, 'unavailable_issue'],
  [/schema|zod|validat|validac|invalid|malformed|parse|json|mismatch/i, 'schema_issue'],
  [/^apply_failed$/, 'application_issue'],
  [
    /^apply_conflict$|persist|storage|quota|indexeddb|guarda|commit|write|disk/i,
    'persistence_issue',
  ],
];

export const RAYEN_SYNC_ERROR_KINDS = [
  'concurrency',
  'local_write_conflict',
  'local_write_failed',
  'timeout',
  'unavailable',
  'permission_denied',
  'policy_unavailable',
  'unsupported',
  'invalid_response',
  'unexpected',
] as const;

const KNOWN_ISSUE_CODES = new Set<string>(OPERATIONAL_TELEMETRY_ISSUE_CODES);

/** Bounded operational magnitudes. Counts and sizes are non-negative; durations may be negative. */
const COUNT_KEYS = tokens(`
  count patientCount issueCount recordCount eventCount documentCount clinicalDocumentCount
  clinicalFieldCount pendingTasks maxPendingTasks retryCount attempt attempts maxAttempts batchSize
  pageCount rowCount totalCount failedCount blockedCount occupiedCount unchangedCount selectedCount
  eligibleCount correctionCount limitCount categorizedCount localErrorCount droppedCount
  catalogDenialCount recordDenialCount degradedCount
`);
const DURATION_KEYS = tokens(`
  durationMs elapsedMs timeoutMs remainingMs ttlMs ageMs pendingAgeMs oldestPendingAgeMs debounceMs blockedForMs
  p50Ms p90Ms maxMs
  driftSeconds remainingSeconds
`);
const SIZE_KEYS = tokens(`
  sizeBytes byteSize uploadBytes maxBytes queryLength sourceTextLength maxLength derivedBytes
  syncHistoryBytes checkpointBytes vitalsHistoryBytes scoresBytes movementDerivedBytes
`);
const [MAX_COUNT, MAX_DURATION_MS, MAX_SIZE] = [1_000_000, 86_400_000, 1_073_741_824];

const NUMERIC_BOUNDS = new Map<string, { min: number; max: number }>([
  // Eloísa sync issues per `source:cause` (e.g. `patch:batch_field_changed`): closed enums only.
  ...[...COUNT_KEYS, ...RAYEN_SYNC_ISSUE_CAUSE_KEYS].map(
    key => [key, { min: 0, max: MAX_COUNT }] as const
  ),
  ...DURATION_KEYS.map(key => [key, { min: -MAX_DURATION_MS, max: MAX_DURATION_MS }] as const),
  ...SIZE_KEYS.map(key => [key, { min: 0, max: MAX_SIZE }] as const),
]);

/** Booleans carry a single bit, but the key still has to be a known operational flag. */
const BOOLEAN_KEYS = new Set(
  tokens(
    'isOnline offline allowed authBootstrapPending fallbackUsed truncated retried splitDay mixedDenialCodes'
  )
);

/**
 * String context values must come from a closed enum owned by a real producer. Anything else is
 * dropped: a snake_case shape check would still happily forward `paciente_juan_perez`.
 */
const STRING_ENUMS = new Map<string, ReadonlySet<string>>(
  Object.entries({
    runtimeState: RUNTIME_STATES.join(' '),
    status: OPERATIONAL_TELEMETRY_STATUSES.join(' '),
    stage: `ai_transform client_recovery done error extract_text firebase_ready persisting_structure
      save_draft unexpected uploading validating`,
    reason: `offline ready manual manual_override autosave ai_import no_effect no_records
      missing_record missing_remote_record missing_base_version record_load_failed invalid_format
      invalid_json invalid_shape auth_connecting auth_loading auth_unavailable backend_schema_drift
      backend_too_old compatible client_too_old_for_backend base_version_mismatch remote_blocked
      episode_closed clinical_day_changed historical_archive_failed default_local_priority
      default_remote_priority metadata_remote_priority admin_remote_priority stale_day
      duplicate_episode unsupported_layout carryover_overlay_failed unheld_newer_local_replaced
      occupant_changed`,
    // Which path queued a task that ended in CONFLICT, and which sync notice the person saw.
    origin: SYNC_TASK_ORIGINS.join(' '),
    noticeKind: OPERATIONAL_TELEMETRY_SYNC_NOTICE_KINDS.join(' '),
    region: 'us-central1 southamerica-east1 southamerica-west1',
    errorCode: `functions/internal functions/unavailable functions/deadline-exceeded
      permission-denied unauthenticated unavailable deadline-exceeded resource-exhausted
      failed-precondition cancelled internal unknown invalid_document reader_unavailable
      not-found aborted already-exists invalid-argument`,
    readScope: 'day episode',
    // Second opinion before a permission storm ends the session.
    probeOutcome: 'readable denied timeout failed recent_recovery',
    // Where an error-service failure came from, and the class of the thrown error.
    errorSource: 'unhandled_rejection uncaught_error render_crash logged',
    errorName: `Error TypeError RangeError ReferenceError SyntaxError AggregateError
      AbortError QuotaExceededError DataCloneError InvalidStateError NotFoundError NetworkError
      SecurityError TimeoutError UnknownError ConstraintError VersionError DataError
      TransactionInactiveError DatabaseClosedError OpenFailedError MissingAPIError UpgradeError
      FirebaseError HttpsError ConcurrencyError VersionMismatchError SyncQueueAckError
      DailyRecordFreshnessGateError DailyRecordWriteBlockedOutcomeError DataRegressionError
      AuthoritativeDailyRecordConflictError ClinicalDerivedReadError CensusMonthUnavailableError
      RayenRunSupersededError RayenStructuralPlanChangedError OperationalError
      ${OTHER_ERROR_NAME}`,
    errorKind: RAYEN_SYNC_ERROR_KINDS.join(' '),
    failureReason: RAYEN_SYNC_FAILURE_REASONS.join(' '),
    captureCheck: RAYEN_CAPTURE_FAILURE_CHECKS.join(' '),
    issueReason: RAYEN_SYNC_ISSUE_REASONS.join(' '),
  }).map(([key, values]) => [key, new Set(tokens(values))])
);

/**
 * Which Eloísa extension the computer ran: its version and the first 12 hex characters of its
 * package fingerprint. The shape alone bounds them; any other value is dropped.
 */
const STRING_PATTERNS = new Map<string, RegExp>([
  ['extensionVersion', /^\d{1,3}\.\d{1,3}\.\d{1,3}$/],
  ['extensionBuild', /^[a-f0-9]{12}$/],
]);

/** An error class outside the list still says that an error was thrown, without its name. */
const STRING_ENUM_FALLBACKS = new Map<string, string>([['errorName', OTHER_ERROR_NAME]]);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const asString = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Stable code for an issue. Already classified codes pass through unchanged (idempotent). */
export const classifyOperationalTelemetryIssue = (raw: unknown): OperationalTelemetryIssueCode => {
  const text = asString(raw);
  if (KNOWN_ISSUE_CODES.has(text)) return text as OperationalTelemetryIssueCode;
  for (const [pattern, code] of ISSUE_PATTERNS) {
    if (pattern.test(text)) return code;
  }
  return OPERATIONAL_TELEMETRY_UNCLASSIFIED_ISSUE;
};

export const normalizeOperationalTelemetryOperation = (raw: unknown): string => {
  const value = asString(raw).trim();
  return ALLOWED_OPERATIONS.has(value) ? value : OPERATIONAL_TELEMETRY_FALLBACK_OPERATION;
};

export type OperationalTelemetryContextValue = string | number | boolean | null;

/** Allowlist-only context. Returns the kept entries plus how many keys were refused. */
export const sanitizeOperationalTelemetryContextValues = (
  context: unknown
): { context: Record<string, OperationalTelemetryContextValue>; droppedCount: number } => {
  const out: Record<string, OperationalTelemetryContextValue> = {};
  let droppedCount = 0;
  if (!context || typeof context !== 'object' || Array.isArray(context)) {
    return { context: out, droppedCount };
  }
  for (const [key, raw] of Object.entries(context as Record<string, unknown>)) {
    if (Object.keys(out).length >= OPERATIONAL_TELEMETRY_MAX_CONTEXT_KEYS) {
      droppedCount += 1;
      continue;
    }
    const bounds = NUMERIC_BOUNDS.get(key);
    if (bounds && typeof raw === 'number' && Number.isFinite(raw)) {
      out[key] = Math.min(bounds.max, Math.max(bounds.min, Math.round(raw * 1000) / 1000));
      continue;
    }
    if (BOOLEAN_KEYS.has(key) && typeof raw === 'boolean') {
      out[key] = raw;
      continue;
    }
    const allowedValues = STRING_ENUMS.get(key);
    if (allowedValues && typeof raw === 'string' && allowedValues.has(raw)) {
      out[key] = raw;
      continue;
    }
    if (typeof raw === 'string' && STRING_PATTERNS.get(key)?.test(raw)) {
      out[key] = raw;
      continue;
    }
    const fallback = STRING_ENUM_FALLBACKS.get(key);
    if (fallback && typeof raw === 'string') {
      out[key] = fallback;
      continue;
    }
    droppedCount += 1;
  }
  return { context: out, droppedCount };
};

export interface OperationalTelemetryPrivacyInput {
  category?: unknown;
  status?: unknown;
  operation?: unknown;
  timestamp?: unknown;
  date?: unknown;
  runtimeState?: unknown;
  issues?: unknown;
  context?: unknown;
  /** Carried over so re-sanitizing an already sanitized payload keeps the same drop count. */
  droppedContextKeys?: unknown;
}

export interface SanitizedOperationalTelemetryPayload {
  category: OperationalTelemetryPrivacyCategory;
  status: OperationalTelemetryPrivacyStatus;
  operation: string;
  timestamp: string;
  date?: string;
  runtimeState?: string;
  issues: OperationalTelemetryIssueCode[];
  context: Record<string, OperationalTelemetryContextValue>;
  droppedContextKeys: string[];
}

const CATEGORY_VALUES = new Set<string>(OPERATIONAL_TELEMETRY_CATEGORIES);
const STATUS_VALUES = new Set<string>(OPERATIONAL_TELEMETRY_STATUSES);
const RUNTIME_STATE_VALUES = new Set(RUNTIME_STATES);

/** Normalized to ISO so a timestamp cannot smuggle free text; unparsable input becomes ''. */
const normalizeTimestamp = (raw: unknown): string => {
  const value = asString(raw);
  if (!value) return '';
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString();
};

const countCarriedDrops = (raw: unknown): number =>
  Array.isArray(raw)
    ? raw.filter(entry => entry === OPERATIONAL_TELEMETRY_DROPPED_KEY_TOKEN).length
    : 0;

/**
 * Single gate for everything that leaves the device. Idempotent: sanitizing an already sanitized
 * payload returns an identical payload, which is what lets the adapter and the ingest both run it.
 */
export const sanitizeOperationalTelemetryEvent = (
  input: OperationalTelemetryPrivacyInput
): SanitizedOperationalTelemetryPayload => {
  const category = asString(input.category);
  const status = asString(input.status);
  const date = asString(input.date);
  const runtimeState = asString(input.runtimeState);
  const { context, droppedCount } = sanitizeOperationalTelemetryContextValues(
    input.operation === 'error_service_log'
      ? withErrorServiceCause(input.context, input.issues)
      : input.context
  );
  const drops = Math.min(
    droppedCount + countCarriedDrops(input.droppedContextKeys),
    OPERATIONAL_TELEMETRY_MAX_CONTEXT_KEYS
  );
  return {
    // An out-of-union category or status cannot be a trustworthy report, so it degrades instead of
    // being echoed back: `integration` is the generic bucket and `degraded` never pages anyone.
    category: (CATEGORY_VALUES.has(category)
      ? category
      : 'integration') as OperationalTelemetryPrivacyCategory,
    status: (STATUS_VALUES.has(status) ? status : 'degraded') as OperationalTelemetryPrivacyStatus,
    operation: normalizeOperationalTelemetryOperation(input.operation),
    timestamp: normalizeTimestamp(input.timestamp),
    date: ISO_DATE.test(date) ? date : undefined,
    runtimeState: RUNTIME_STATE_VALUES.has(runtimeState) ? runtimeState : undefined,
    issues: (Array.isArray(input.issues) ? input.issues : [])
      .slice(0, OPERATIONAL_TELEMETRY_MAX_ISSUES)
      .map(classifyOperationalTelemetryIssue),
    context,
    droppedContextKeys: Array.from(
      { length: drops },
      () => OPERATIONAL_TELEMETRY_DROPPED_KEY_TOKEN
    ),
  };
};
