/**
 * Lightweight RS256 Firebase ID token verification for Netlify functions using Node crypto only
 * (zero Firebase Web/Admin SDK imports, preserving Netlify runtime isolation).
 */
import { createVerify } from 'node:crypto';
import { isUserRole } from '../../../../src/shared/access/roleAccessMatrix';

const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const DEFAULT_PROJECT_ID = 'hhr-pruebas';
const DEFAULT_CERT_TTL_MS = 5 * 60_000;
const MAX_CERT_TTL_MS = 60 * 60_000;
const CERT_FETCH_TIMEOUT_MS = 4_000;
const MANAGED_SESSION_TTL_SEC = 43_200;

interface JwtHeader {
  alg?: unknown;
  kid?: unknown;
}

interface JwtPayload {
  aud?: unknown;
  iss?: unknown;
  sub?: unknown;
  exp?: unknown;
  iat?: unknown;
  auth_time?: unknown;
  role?: unknown;
  hhrAccountVersion?: unknown;
}

export interface AlertTokenVerifierOptions {
  projectId?: string;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

const decodeBase64UrlJson = <T>(segment: string): T | null => {
  try {
    return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
};

const parseMaxAgeMs = (cacheControl: string | null): number => {
  if (!cacheControl) return DEFAULT_CERT_TTL_MS;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_CERT_TTL_MS;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_CERT_TTL_MS;
  return Math.min(seconds * 1000, MAX_CERT_TTL_MS);
};

export const extractBearerToken = (authorizationHeader: string | undefined): string | null => {
  if (typeof authorizationHeader !== 'string') return null;
  const trimmed = authorizationHeader.trim();
  if (!trimmed) return null;
  const [scheme, token, extra] = trimmed.split(/\s+/);
  if (scheme !== 'Bearer' || !token || extra) return null;
  return token;
};

export const resolveTelemetryProjectId = (
  env: Record<string, string | undefined> = process.env
): string =>
  env.VITE_FIREBASE_PROJECT_ID?.trim() ||
  env.FIREBASE_PROJECT_ID?.trim() ||
  env.GCLOUD_PROJECT?.trim() ||
  DEFAULT_PROJECT_ID;

export const createAlertTokenVerifier = (options: AlertTokenVerifierOptions = {}) => {
  const projectId = options.projectId || resolveTelemetryProjectId();
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;

  let cachedCerts: Record<string, string> | null = null;
  let cacheExpiresAt = 0;

  const loadCerts = async (forceRefresh = false): Promise<Record<string, string> | null> => {
    const currentMs = now();
    if (!forceRefresh && cachedCerts && currentMs < cacheExpiresAt) {
      return cachedCerts;
    }
    try {
      const response = await fetchImpl(GOOGLE_SECURETOKEN_CERTS_URL, {
        redirect: 'error',
        signal: AbortSignal.timeout(CERT_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) return null;
      const payload = (await response.json()) as unknown;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
      const nextCerts: Record<string, string> = {};
      for (const [kid, cert] of Object.entries(payload)) {
        if (typeof cert === 'string' && cert.includes('BEGIN CERTIFICATE')) {
          nextCerts[kid] = cert;
        }
      }
      if (Object.keys(nextCerts).length === 0) return null;
      cachedCerts = nextCerts;
      cacheExpiresAt = currentMs + parseMaxAgeMs(response.headers.get('cache-control'));
      return cachedCerts;
    } catch {
      return null;
    }
  };

  return async (authorizationHeader: string | undefined): Promise<boolean> => {
    const token = extractBearerToken(authorizationHeader);
    if (!token || token.length > 8192) return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [headerPart, payloadPart, signaturePart] = parts;
    if (!headerPart || !payloadPart || !signaturePart) return false;

    const header = decodeBase64UrlJson<JwtHeader>(headerPart);
    const payload = decodeBase64UrlJson<JwtPayload>(payloadPart);
    if (!header || !payload) return false;
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) return false;

    const nowSec = Math.floor(now() / 1000);
    const expectedIssuer = `https://securetoken.google.com/${projectId}`;
    if (
      payload.aud !== projectId ||
      payload.iss !== expectedIssuer ||
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      payload.sub.length > 128 ||
      typeof payload.exp !== 'number' ||
      !Number.isFinite(payload.exp) ||
      payload.exp <= nowSec ||
      typeof payload.iat !== 'number' ||
      !Number.isFinite(payload.iat) ||
      payload.iat > nowSec + 60 ||
      (payload.auth_time !== undefined &&
        (typeof payload.auth_time !== 'number' ||
          !Number.isFinite(payload.auth_time) ||
          payload.auth_time > nowSec + 60)) ||
      (payload.role !== undefined && !isUserRole(payload.role)) ||
      (payload.sub.startsWith('hhrn_') &&
        (typeof payload.hhrAccountVersion !== 'number' ||
          !Number.isFinite(payload.hhrAccountVersion) ||
          typeof payload.auth_time !== 'number' ||
          nowSec >= payload.auth_time + MANAGED_SESSION_TTL_SEC))
    ) {
      return false;
    }

    let certs = await loadCerts(false);
    let cert = certs?.[header.kid];
    if (!cert) {
      certs = await loadCerts(true);
      cert = certs?.[header.kid];
    }
    if (!cert) return false;

    try {
      const verifier = createVerify('RSA-SHA256');
      verifier.update(`${headerPart}.${payloadPart}`);
      verifier.end();
      return verifier.verify(cert, Buffer.from(signaturePart, 'base64url'));
    } catch {
      return false;
    }
  };
};
