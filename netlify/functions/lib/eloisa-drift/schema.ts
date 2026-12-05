import { createHash, timingSafeEqual } from 'node:crypto';
import { isOriginAllowed } from '../http';

export const DRIFT_SCHEMA = 'hhr-eloisa-drift-v1';
export const MAX_DRIFT_BODY_BYTES = 24 * 1024;
export const MAX_SKELETON_CHARS = 6_000;

const ALLOWED_CODES = new Set([
  'webpack_drift',
  'view_unrecognized',
  'worklist_jsx_fallback',
  'worklist_sorted_fallback',
  'worklist_nursing_fallback',
  'medication_units_fallback',
]);

const SAFE_TOKEN_RE = /^[a-z0-9._:-]{1,64}$/i;
const SAFE_ROUTE_RE = /^\/(?:[a-z0-9:_-]{1,40}(?:\/[a-z0-9:_-]{1,40}){0,7})?$/i;
const SAFE_VIEWPORT_RE = /^(?:unknown|\d{2,5}x\d{2,5})$/;
const SAFE_VERSION_RE = /^(?:unknown|\d+\.\d+\.\d+)$/;
const CHROME_EXTENSION_ORIGIN_RE = /^chrome-extension:\/\/[a-p]{32}$/;

const RUN_RE = /\b\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]\b/;
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const LONG_DIGITS_RE = /\d{7,}/;

export interface SanitizedEloisaDriftDomSignals {
  hasAppBar: boolean;
  hasMain: boolean;
  hasTablist: boolean;
  hasSearchInput: boolean;
  hasTable: boolean;
  tabIds: string[];
  sectionIds: string[];
}

export interface SanitizedEloisaDriftReport {
  schema: typeof DRIFT_SCHEMA;
  phiFree: true;
  capturedAt: string;
  extensionVersion: string;
  eloisaBuildId: string;
  failureCode: string;
  target: string;
  routePattern: string;
  viewport: string;
  domSignals: SanitizedEloisaDriftDomSignals;
  skeleton: string;
}

export const containsPotentialPhi = (value: unknown): boolean => {
  const text = String(value ?? '');
  return Boolean(text) && (RUN_RE.test(text) || EMAIL_RE.test(text) || LONG_DIGITS_RE.test(text));
};

export const isAllowedDriftOrigin = (origin?: string): boolean => {
  if (!origin) return true;
  if (CHROME_EXTENSION_ORIGIN_RE.test(origin)) return true;
  return isOriginAllowed(origin);
};

export const verifyBearerToken = (
  authHeader: string | undefined,
  expectedToken: string
): boolean => {
  const expected = expectedToken.trim();
  if (!expected) return false;
  const raw = (authHeader ?? '').trim();
  const match = raw.match(/^Bearer\s+(.+)$/i);
  const candidate = match?.[1]?.trim() ?? '';
  if (!candidate) return false;
  const left = Buffer.from(candidate, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
};

const safeStringArray = (list: unknown, limit: number): string[] => {
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  for (const item of list) {
    if (out.length >= limit) break;
    const token = String(item ?? '').trim();
    if (token && SAFE_TOKEN_RE.test(token) && !containsPotentialPhi(token)) {
      out.push(token);
    }
  }
  return out;
};

export type DriftValidationResult =
  { ok: true; report: SanitizedEloisaDriftReport } | { ok: false; error: string };

export const validateEloisaDriftPayload = (
  payload: unknown,
  now: () => number = Date.now
): DriftValidationResult => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'invalid_payload' };
  }
  const raw = payload as Record<string, unknown>;
  if (raw.schema !== DRIFT_SCHEMA || raw.phiFree !== true) {
    return { ok: false, error: 'invalid_schema' };
  }

  const failureCode = String(raw.failureCode ?? '')
    .trim()
    .toLowerCase();
  if (!ALLOWED_CODES.has(failureCode)) {
    return { ok: false, error: 'unsupported_failure_code' };
  }

  const target = String(raw.target ?? 'unknown')
    .trim()
    .toLowerCase();
  if (!SAFE_TOKEN_RE.test(target) || containsPotentialPhi(target)) {
    return { ok: false, error: 'invalid_target' };
  }

  const eloisaBuildId = String(raw.eloisaBuildId ?? 'unknown').trim();
  if (!SAFE_TOKEN_RE.test(eloisaBuildId) || containsPotentialPhi(eloisaBuildId)) {
    return { ok: false, error: 'invalid_build_id' };
  }

  const routePattern = String(raw.routePattern ?? '/').trim();
  if (!SAFE_ROUTE_RE.test(routePattern) || containsPotentialPhi(routePattern)) {
    return { ok: false, error: 'invalid_route_pattern' };
  }

  const viewportRaw = String(raw.viewport ?? 'unknown').trim();
  const viewport = SAFE_VIEWPORT_RE.test(viewportRaw) ? viewportRaw : 'unknown';

  const extensionVersionRaw = String(raw.extensionVersion ?? 'unknown').trim();
  const extensionVersion = SAFE_VERSION_RE.test(extensionVersionRaw)
    ? extensionVersionRaw
    : 'unknown';

  const skeletonRaw =
    typeof raw.skeleton === 'string' ? raw.skeleton.slice(0, MAX_SKELETON_CHARS) : '';
  if (containsPotentialPhi(skeletonRaw)) {
    return { ok: false, error: 'potential_phi_detected' };
  }

  const rawSignals =
    raw.domSignals && typeof raw.domSignals === 'object' && !Array.isArray(raw.domSignals)
      ? (raw.domSignals as Record<string, unknown>)
      : {};

  const domSignals: SanitizedEloisaDriftDomSignals = {
    hasAppBar: rawSignals.hasAppBar === true,
    hasMain: rawSignals.hasMain === true,
    hasTablist: rawSignals.hasTablist === true,
    hasSearchInput: rawSignals.hasSearchInput === true,
    hasTable: rawSignals.hasTable === true,
    tabIds: safeStringArray(rawSignals.tabIds, 12),
    sectionIds: safeStringArray(rawSignals.sectionIds, 24),
  };

  const capturedRaw = typeof raw.capturedAt === 'string' ? Date.parse(raw.capturedAt) : Number.NaN;
  const capturedAt = Number.isFinite(capturedRaw)
    ? new Date(capturedRaw).toISOString()
    : new Date(now()).toISOString();

  const report: SanitizedEloisaDriftReport = {
    schema: DRIFT_SCHEMA,
    phiFree: true,
    capturedAt,
    extensionVersion,
    eloisaBuildId,
    failureCode,
    target,
    routePattern,
    viewport,
    domSignals,
    skeleton: skeletonRaw,
  };

  if (containsPotentialPhi(JSON.stringify(report))) {
    return { ok: false, error: 'potential_phi_detected' };
  }

  return { ok: true, report };
};

export const buildDriftFingerprint = (report: SanitizedEloisaDriftReport): string =>
  `${report.eloisaBuildId}|${report.failureCode}|${report.target}|${report.routePattern}`;

export const hashDriftFingerprint = (fingerprint: string): string =>
  createHash('sha256').update(fingerprint, 'utf8').digest('hex');
