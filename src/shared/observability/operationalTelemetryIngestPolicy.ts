/**
 * Server-side acceptance policy for operational telemetry sent by the browser.
 *
 * The endpoint is reached through `navigator.sendBeacon`, which cannot carry an Authorization
 * header, so it is unauthenticated by design. Everything that enters is therefore treated as
 * untrusted: the body size is capped, the shape is validated, and the result is then pushed
 * through the shared privacy sanitizer a second time — the browser adapter already sanitized
 * before sending, but a hand-crafted POST never went through that adapter.
 *
 * Telemetry describes the system, never a patient. After sanitizing there is no free text left:
 * issues are stable codes, context is an allowlist of bounded values, and the operation is a known
 * literal or the generic bucket.
 */
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import * as z from 'zod/mini';

import {
  OPERATIONAL_TELEMETRY_CATEGORIES,
  OPERATIONAL_TELEMETRY_DROPPED_KEY_TOKEN,
  OPERATIONAL_TELEMETRY_MAX_CONTEXT_KEYS,
  OPERATIONAL_TELEMETRY_MAX_ISSUES,
  OPERATIONAL_TELEMETRY_STATUSES,
  sanitizeOperationalTelemetryContextValues,
  sanitizeOperationalTelemetryEvent,
  type OperationalTelemetryContextValue,
} from './operationalTelemetryPrivacy';
import { DAILY_ACTION_SUMMARY_KEYS, isDailyActionOperation } from './dailyActionSummaryContract';

export const OPERATIONAL_TELEMETRY_MAX_BODY_BYTES = 8 * 1024;
const MAX_STRING = 200;

const eventSchema = z.object({
  category: z.enum(OPERATIONAL_TELEMETRY_CATEGORIES),
  status: z.enum(OPERATIONAL_TELEMETRY_STATUSES),
  operation: z.string().check(z.minLength(1), z.maxLength(80)),
  timestamp: z.iso.datetime({ offset: true }),
  date: z.optional(z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/))),
  runtimeState: z.optional(z.string().check(z.maxLength(40))),
  issues: z.optional(
    z
      .array(z.string().check(z.maxLength(MAX_STRING * 2)))
      .check(z.maxLength(OPERATIONAL_TELEMETRY_MAX_ISSUES))
  ),
  context: z.optional(z.record(z.string(), z.unknown())),
  droppedContextKeys: z.optional(
    z
      .array(z.string().check(z.maxLength(40)))
      .check(z.maxLength(OPERATIONAL_TELEMETRY_MAX_CONTEXT_KEYS))
  ),
});

const envelopeSchema = z.object({
  source: z.literal('hhr_operational_telemetry'),
  event: eventSchema,
});

export interface SanitizedOperationalTelemetryEvent {
  category: (typeof OPERATIONAL_TELEMETRY_CATEGORIES)[number];
  status: (typeof OPERATIONAL_TELEMETRY_STATUSES)[number];
  operation: string;
  timestamp: string;
  date?: string;
  runtimeState?: string;
  issues: string[];
  context: Record<string, OperationalTelemetryContextValue>;
  droppedContextKeys: string[];
}

export type OperationalTelemetryIngestResult =
  | { ok: true; event: SanitizedOperationalTelemetryEvent }
  | { ok: false; reason: 'too_large' | 'invalid_json' | 'invalid_shape' };

/**
 * Kept for callers that only need the context gate. Rejected keys are reported as opaque tokens:
 * the key name itself is attacker-controlled input and must not be echoed back into a log or mail.
 */
export const sanitizeOperationalTelemetryContext = (
  context: Record<string, unknown> | undefined
): { context: Record<string, OperationalTelemetryContextValue>; dropped: string[] } => {
  const { context: kept, droppedCount } = sanitizeOperationalTelemetryContextValues(context);
  return {
    context: kept,
    dropped: Array.from(
      { length: Math.min(droppedCount, OPERATIONAL_TELEMETRY_MAX_CONTEXT_KEYS) },
      () => OPERATIONAL_TELEMETRY_DROPPED_KEY_TOKEN
    ),
  };
};

export const parseOperationalTelemetryBody = (
  body: string | null | undefined
): OperationalTelemetryIngestResult => {
  if (!body) return { ok: false, reason: 'invalid_json' };
  if (Buffer.byteLength(body, 'utf8') > OPERATIONAL_TELEMETRY_MAX_BODY_BYTES) {
    return { ok: false, reason: 'too_large' };
  }
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  const parsed = envelopeSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: 'invalid_shape' };
  // Shape first, privacy second: validation proves the envelope, sanitizing decides what survives.
  const event = sanitizeOperationalTelemetryEvent(parsed.data.event);
  return {
    ok: true,
    event: isDailyActionOperation(event.operation) ? toDailyActionSummary(event) : event,
  };
};

/**
 * A daily-action timing summary describes durations, never a day or a patient. Whatever a hand-made
 * request adds is dropped here: the date, issues and every context key outside the closed numbers.
 */
const toDailyActionSummary = (
  event: SanitizedOperationalTelemetryEvent
): SanitizedOperationalTelemetryEvent => {
  const context: Record<string, OperationalTelemetryContextValue> = {};
  for (const key of DAILY_ACTION_SUMMARY_KEYS) {
    if (typeof event.context[key] === 'number') context[key] = event.context[key];
  }
  const dropped = Object.keys(event.context).length - Object.keys(context).length;
  return {
    category: event.category,
    status: event.status,
    operation: event.operation,
    timestamp: event.timestamp,
    issues: [],
    context,
    droppedContextKeys: [
      ...event.droppedContextKeys,
      ...Array.from({ length: dropped }, () => OPERATIONAL_TELEMETRY_DROPPED_KEY_TOKEN),
    ].slice(0, OPERATIONAL_TELEMETRY_MAX_CONTEXT_KEYS),
  };
};

/**
 * An Eloísa sync that failed only because a source was unreachable or slow is repeated by the
 * next run and the screen already says so. Nobody has to fix anything, so it is logged, not mailed.
 */
const RETRYABLE_SYNC_ISSUES: ReadonlySet<string> = new Set(['unavailable_issue', 'timeout_issue']);

const isRetryableSyncFailure = (operation: string, issues: readonly string[] = []): boolean =>
  operation === 'rayen_sync_run' &&
  issues.length > 0 &&
  issues.every(issue => RETRYABLE_SYNC_ISSUES.has(issue));

/**
 * A section that could not load (usually a release replaced it while the tab was open) shows its
 * own reload action in place. The person already has the fix; a mail cannot add anything.
 */
const RESOLVED_IN_PLACE_OPERATIONS: ReadonlySet<string> = new Set(['chunk_load_recovery']);

/** An access gate refusing an unlisted email did its job: log it, do not page as an outage. */
const isExpectedAccessRefusal = (operation: string, runtimeState?: string): boolean =>
  operation === 'resolve_general_login_access' && runtimeState === 'unauthorized';

/** Only outcomes that need a human are mailed; everything else is just logged. */
export const shouldAlertOperationalTelemetry = (
  event: Pick<SanitizedOperationalTelemetryEvent, 'status' | 'operation'> & {
    issues?: readonly string[];
    runtimeState?: string;
  }
): boolean =>
  event.status === 'failed' &&
  !RESOLVED_IN_PLACE_OPERATIONS.has(event.operation) &&
  // A timing summary only counts; even a hand-made `failed` one never reaches the alert queue.
  !isDailyActionOperation(event.operation) &&
  !isRetryableSyncFailure(event.operation, event.issues) &&
  !isExpectedAccessRefusal(event.operation, event.runtimeState);

const PRIVACY_NOTE =
  'Por privacidad, los mensajes de error detallados NO salen del dispositivo: quedan solo en el ' +
  'navegador. Revisa Observabilidad → Servicios externos en HHR para el detalle local.';

export const buildOperationalTelemetryAlert = (
  event: SanitizedOperationalTelemetryEvent,
  siteLabel: string
): { subject: string; body: string } => {
  const statusLabel = event.status === 'failed' ? 'FALLO' : 'PARCIAL';
  const subject = `[HHR] ${statusLabel} · ${event.operation} · ${event.date ?? getClinicalCalendarDateISO(new Date(event.timestamp))}`;
  const lines = [
    `Sitio: ${siteLabel}`,
    `Operación: ${event.operation} (${event.category})`,
    `Estado: ${event.status}`,
    `Momento: ${event.timestamp}`,
    event.date ? `Día clínico: ${event.date}` : null,
    event.runtimeState ? `Runtime: ${event.runtimeState}` : null,
    '',
    event.issues.length
      ? 'Códigos de incidencia (sin texto libre):'
      : 'Sin incidencias detalladas.',
    ...event.issues.map(issue => `- ${issue}`),
    '',
    'Contexto operacional (sin datos de pacientes):',
    ...Object.entries(event.context).map(([key, value]) => `- ${key}: ${String(value)}`),
    `- claves de contexto descartadas: ${event.droppedContextKeys.length}`,
    '',
    PRIVACY_NOTE,
  ].filter((line): line is string => line !== null);
  return { subject, body: lines.join('\n') };
};
