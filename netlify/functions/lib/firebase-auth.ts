import { safeErrorLog, safeErrorMessage } from './safe-error-message';
import { createHash, createVerify } from 'node:crypto';
import { doc, getDoc } from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const TOKEN_CLOCK_SKEW_SECONDS = 300;
const OUTBOUND_AUTH_TIMEOUT_MS = 10_000;
export const DEFAULT_ROLE_CACHE_TTL_MS = 20_000;
export const MAX_ROLE_CACHE_ENTRIES = 256;
const PASSWORD_SESSION_MAX_AGE_SECONDS = 43_200;

type JwtHeader = {
  alg?: string;
  kid?: string;
  typ?: string;
};

export type FirebaseJwtPayload = {
  aud?: string;
  iss?: string;
  sub?: string;
  exp?: number;
  iat?: number;
  auth_time?: number;
  email?: string;
  email_verified?: boolean;
  user_id?: string;
  firebase?: {
    sign_in_provider?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

export type AuthorizedRoleRequest = {
  email: string;
  role: string;
  token: FirebaseJwtPayload;
};

type FetchLike = typeof fetch;
type RoleResolutionOptions = {
  bearerToken?: string;
  decodedToken?: FirebaseJwtPayload;
  fetchImpl?: FetchLike;
  throwOnLookupError?: boolean;
  bypassRoleCache?: boolean;
  roleCacheTtlMs?: number;
  nowMs?: number;
};
type CallableRoleResponse = {
  role?: string | null;
};
type CallableEnvelope = {
  result?: CallableRoleResponse | null;
  data?: CallableRoleResponse | null;
  error?: {
    message?: string;
    status?: string;
  } | null;
};

const normalizeEmail = (value: string): string =>
  typeof value === 'string' ? value.trim().toLowerCase() : '';

const decodeBase64Url = (value: string): Buffer => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64');
};

const parseJwt = (token: string) => {
  const parts = token.split('.');
  const [headerPart, payloadPart, signaturePart] = parts;
  if (
    parts.length !== 3 ||
    headerPart === undefined ||
    payloadPart === undefined ||
    signaturePart === undefined
  ) {
    throw new Error('Malformed Firebase ID token.');
  }

  const header = JSON.parse(decodeBase64Url(headerPart).toString('utf8')) as JwtHeader;
  const payload = JSON.parse(decodeBase64Url(payloadPart).toString('utf8')) as FirebaseJwtPayload;
  const signature = decodeBase64Url(signaturePart);

  return {
    header,
    payload,
    signature,
    signingInput: `${headerPart}.${payloadPart}`,
  };
};

const extractMaxAgeSeconds = (cacheControl: string | null): number | null => {
  if (!cacheControl) return null;

  const match = cacheControl.match(/max-age=(\d+)/i);
  return match ? Number(match[1]) : null;
};

let cachedFirebaseSigningKeys: {
  expiresAt: number;
  certificates: Record<string, string>;
} | null = null;
let inFlightFirebaseSigningKeys: Promise<Record<string, string>> | null = null;

type CachedRoleEntry = {
  role: string;
  expiresAt: number;
};

const roleResolutionCache = new Map<string, CachedRoleEntry>();
const inFlightRoleLookups = new Map<string, Promise<string>>();

export const resetRoleResolutionCacheForTests = (): void => {
  roleResolutionCache.clear();
  inFlightRoleLookups.clear();
};

export const resetFirebaseSigningKeyCacheForTests = (): void => {
  cachedFirebaseSigningKeys = null;
  inFlightFirebaseSigningKeys = null;
  resetRoleResolutionCacheForTests();
};

const buildRoleCacheKey = (bearerToken: string): string =>
  createHash('sha256')
    .update(`${resolveFunctionsRegion()}|${resolveFirebaseProjectId()}|${bearerToken}`)
    .digest('hex');

const computeRoleCacheExpiresAt = (
  nowMs: number,
  ttlMs: number,
  decodedToken?: FirebaseJwtPayload
): number => {
  let expiresAt = nowMs + ttlMs;
  if (typeof decodedToken?.exp === 'number') {
    expiresAt = Math.min(expiresAt, decodedToken.exp * 1000);
  }
  if (
    decodedToken?.firebase?.sign_in_provider === 'password' &&
    typeof decodedToken.auth_time === 'number'
  ) {
    expiresAt = Math.min(
      expiresAt,
      (decodedToken.auth_time + PASSWORD_SESSION_MAX_AGE_SECONDS) * 1000
    );
  }
  return expiresAt;
};

const readCachedRole = (cacheKey: string, nowMs: number): string | null => {
  const entry = roleResolutionCache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    roleResolutionCache.delete(cacheKey);
    return null;
  }
  return entry.role;
};

const writeCachedRole = (
  cacheKey: string,
  role: string,
  nowMs: number,
  ttlMs: number,
  decodedToken?: FirebaseJwtPayload
): void => {
  if (role === 'unauthorized' || ttlMs <= 0) return;
  const expiresAt = computeRoleCacheExpiresAt(nowMs, ttlMs, decodedToken);
  if (expiresAt <= nowMs) return;

  if (roleResolutionCache.size >= MAX_ROLE_CACHE_ENTRIES && !roleResolutionCache.has(cacheKey)) {
    for (const [key, entry] of roleResolutionCache) {
      if (entry.expiresAt <= nowMs) {
        roleResolutionCache.delete(key);
      }
    }
    while (roleResolutionCache.size >= MAX_ROLE_CACHE_ENTRIES) {
      const oldestKey = roleResolutionCache.keys().next().value;
      if (oldestKey === undefined) break;
      roleResolutionCache.delete(oldestKey);
    }
  }
  roleResolutionCache.set(cacheKey, { role, expiresAt });
};

const normalizeConfiguredRole = (role: unknown): string =>
  typeof role === 'string' && role.trim() ? role : 'unauthorized';

const SANTIAGO_FUNCTIONS_REGION = 'southamerica-west1';
const US_FUNCTIONS_REGION = 'us-central1';

const resolveFunctionsRegion = (projectId = resolveFirebaseProjectId()): string => {
  const explicitRegion = String(process.env.FIREBASE_FUNCTIONS_REGION || '').trim();
  if (explicitRegion) {
    return explicitRegion;
  }
  return projectId === 'hhr-pruebas' ? SANTIAGO_FUNCTIONS_REGION : US_FUNCTIONS_REGION;
};

const buildCheckUserRoleCallableUrlForRegion = (projectId: string, region: string): string => {
  const callableName =
    region === SANTIAGO_FUNCTIONS_REGION ? 'checkUserRoleSantiago' : 'checkUserRole';
  return `https://${region}-${projectId}.cloudfunctions.net/${callableName}`;
};

const buildCheckUserRoleCandidateUrls = (): string[] => {
  const projectId = resolveFirebaseProjectId();
  const primaryRegion = resolveFunctionsRegion(projectId);
  const primaryUrl = buildCheckUserRoleCallableUrlForRegion(projectId, primaryRegion);
  if (primaryRegion !== SANTIAGO_FUNCTIONS_REGION) {
    return [primaryUrl];
  }
  return [primaryUrl, buildCheckUserRoleCallableUrlForRegion(projectId, US_FUNCTIONS_REGION)];
};

const parseCallableRoleResponse = (payload: CallableEnvelope): string => {
  if (payload?.error?.message) {
    throw new Error(payload.error.message);
  }

  const resultRole = payload?.result?.role ?? payload?.data?.role;
  return normalizeConfiguredRole(resultRole);
};

const isAuthoritativeRoleHttpDenial = (status: number): boolean => status === 401 || status === 403;

const invokeCheckUserRoleUrl = async (
  url: string,
  bearerToken: string,
  fetchImpl: FetchLike
): Promise<{ ok: true; role: string } | { ok: false; status: number; message: string }> => {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ data: {} }),
    signal: AbortSignal.timeout(OUTBOUND_AUTH_TIMEOUT_MS),
  });

  let payload: CallableEnvelope | null = null;
  try {
    payload = (await response.json()) as CallableEnvelope;
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const message = payload?.error?.message || `Canonical role lookup failed (${response.status}).`;
    return { ok: false, status: response.status, message };
  }

  return { ok: true, role: parseCallableRoleResponse(payload || {}) };
};

const resolveRoleViaCanonicalCallable = async (
  bearerToken: string,
  fetchImpl: FetchLike
): Promise<string> => {
  const candidateUrls = buildCheckUserRoleCandidateUrls();
  let lastError: unknown;

  for (const [index, url] of candidateUrls.entries()) {
    const hasFallback = index < candidateUrls.length - 1;
    try {
      const outcome = await invokeCheckUserRoleUrl(url, bearerToken, fetchImpl);
      if (outcome.ok) {
        return outcome.role;
      }
      lastError = new Error(outcome.message);
      if (!hasFallback || isAuthoritativeRoleHttpDenial(outcome.status)) {
        throw lastError;
      }
    } catch (error) {
      lastError = error;
      if (!hasFallback) {
        throw error;
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Canonical role lookup failed.');
};

const resolveRoleViaCanonicalCallableWithCoalescing = async (
  bearerToken: string,
  fetchImpl: FetchLike,
  options: {
    bypassRoleCache: boolean;
    roleCacheTtlMs: number;
    nowMs: number;
    decodedToken?: FirebaseJwtPayload;
  }
): Promise<string> => {
  const cacheKey = buildRoleCacheKey(bearerToken);
  if (!options.bypassRoleCache) {
    const cached = readCachedRole(cacheKey, options.nowMs);
    if (cached) {
      return cached;
    }
  }

  if (!options.bypassRoleCache) {
    const existing = inFlightRoleLookups.get(cacheKey);
    if (existing) {
      return existing;
    }
  }

  const lookupPromise = resolveRoleViaCanonicalCallable(bearerToken, fetchImpl)
    .then(role => {
      if (!options.bypassRoleCache) {
        writeCachedRole(
          cacheKey,
          role,
          options.nowMs,
          options.roleCacheTtlMs,
          options.decodedToken
        );
      }
      return role;
    })
    .finally(() => {
      if (inFlightRoleLookups.get(cacheKey) === lookupPromise) {
        inFlightRoleLookups.delete(cacheKey);
      }
    });

  if (!options.bypassRoleCache) {
    inFlightRoleLookups.set(cacheKey, lookupPromise);
  }
  return lookupPromise;
};

const fetchFirebaseSigningKeys = async (fetchImpl: FetchLike): Promise<Record<string, string>> => {
  if (cachedFirebaseSigningKeys && cachedFirebaseSigningKeys.expiresAt > Date.now()) {
    return cachedFirebaseSigningKeys.certificates;
  }

  if (inFlightFirebaseSigningKeys) {
    return inFlightFirebaseSigningKeys;
  }

  const fetchPromise = (async () => {
    const response = await fetchImpl(FIREBASE_CERTS_URL, {
      signal: AbortSignal.timeout(OUTBOUND_AUTH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`Unable to fetch Firebase signing certificates (${response.status}).`);
    }

    const certificates = (await response.json()) as Record<string, string>;
    const maxAgeSeconds = extractMaxAgeSeconds(response.headers.get('cache-control')) ?? 3600;
    cachedFirebaseSigningKeys = {
      certificates,
      expiresAt: Date.now() + maxAgeSeconds * 1000,
    };

    return certificates;
  })().finally(() => {
    if (inFlightFirebaseSigningKeys === fetchPromise) {
      inFlightFirebaseSigningKeys = null;
    }
  });

  inFlightFirebaseSigningKeys = fetchPromise;
  return fetchPromise;
};

const verifyFirebaseSignature = (
  signingInput: string,
  signature: Buffer,
  certificate: string
): boolean => {
  const verifier = createVerify('RSA-SHA256');
  verifier.update(signingInput);
  verifier.end();
  return verifier.verify(certificate, signature);
};

const resolveFirebaseProjectId = (): string => {
  const explicitProjectId = String(process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (explicitProjectId) return explicitProjectId;

  const firebaseConfig = String(process.env.FIREBASE_CONFIG || '').trim();
  if (!firebaseConfig) {
    throw new Error('Missing Firebase project ID for token verification.');
  }

  try {
    const parsed = JSON.parse(firebaseConfig) as { projectId?: string };
    if (!parsed.projectId) {
      throw new Error('FIREBASE_CONFIG has no projectId.');
    }
    return parsed.projectId;
  } catch (error) {
    throw new Error(
      error instanceof Error
        ? `Invalid FIREBASE_CONFIG: ${error.message}`
        : 'Invalid FIREBASE_CONFIG.'
    );
  }
};

export const extractBearerToken = (authorizationHeader: string | undefined): string => {
  if (!authorizationHeader) {
    throw new Error('Missing Authorization bearer token.');
  }

  const [scheme, token] = authorizationHeader.trim().split(/\s+/, 2);
  if (scheme !== 'Bearer' || !token) {
    throw new Error('Authorization header must use Bearer token.');
  }

  return token;
};

export const verifyFirebaseIdToken = async (
  token: string,
  options?: { fetchImpl?: FetchLike; nowMs?: number }
): Promise<FirebaseJwtPayload> => {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const nowSeconds = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const projectId = resolveFirebaseProjectId();
  const { header, payload, signature, signingInput } = parseJwt(token);

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
    throw new Error('Unsupported Firebase token header.');
  }

  const certificates = await fetchFirebaseSigningKeys(fetchImpl);
  const certificate = certificates[header.kid];
  if (!certificate) {
    throw new Error('Unknown Firebase signing key.');
  }

  if (!verifyFirebaseSignature(signingInput, signature, certificate)) {
    throw new Error('Invalid Firebase token signature.');
  }

  if (payload.aud !== projectId) {
    throw new Error('Invalid Firebase token audience.');
  }

  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Invalid Firebase token issuer.');
  }

  if (typeof payload.sub !== 'string' || payload.sub.trim().length === 0) {
    throw new Error('Invalid Firebase token subject.');
  }

  if (typeof payload.exp !== 'number' || payload.exp <= nowSeconds - TOKEN_CLOCK_SKEW_SECONDS) {
    throw new Error('Expired Firebase token.');
  }

  if (typeof payload.iat !== 'number' || payload.iat > nowSeconds + TOKEN_CLOCK_SKEW_SECONDS) {
    throw new Error('Invalid Firebase token issued-at time.');
  }

  return payload;
};

export const resolveRoleForEmail = async (
  db: Firestore,
  email: string | undefined,
  options?: RoleResolutionOptions
): Promise<string> => {
  const cleanEmail = normalizeEmail(email || '');
  if (!cleanEmail) {
    return 'unauthorized';
  }

  if (options?.bearerToken) {
    try {
      return await resolveRoleViaCanonicalCallableWithCoalescing(
        options.bearerToken,
        options.fetchImpl ?? fetch,
        {
          bypassRoleCache: options.bypassRoleCache === true,
          roleCacheTtlMs: options.roleCacheTtlMs ?? DEFAULT_ROLE_CACHE_TTL_MS,
          nowMs: options.nowMs ?? Date.now(),
          decodedToken: options.decodedToken,
        }
      );
    } catch (error) {
      console.warn(
        `[NetlifyAuth] canonical role lookup failed for ${cleanEmail}:`,
        safeErrorLog(error)
      );
      if (options.throwOnLookupError) {
        throw new Error(
          error instanceof Error && error.message
            ? safeErrorMessage(error)
            : 'Canonical role lookup unavailable.'
        );
      }
      return 'unauthorized';
    }
  }

  try {
    const roleDoc = await getDoc(doc(db, 'config', 'roles'));
    if (roleDoc.exists()) {
      const rolesMap = (roleDoc.data() || {}) as Record<string, unknown>;
      return normalizeConfiguredRole(rolesMap[cleanEmail]);
    }
  } catch (error) {
    console.warn(
      `[NetlifyAuth] resolveRoleForEmail failed for ${cleanEmail}:`,
      safeErrorLog(error)
    );
  }

  return 'unauthorized';
};

export const authorizeRoleRequest = async (
  db: Firestore,
  authorizationHeader: string | undefined,
  allowedRoles: ReadonlySet<string>,
  options?: Pick<
    RoleResolutionOptions,
    'fetchImpl' | 'bypassRoleCache' | 'roleCacheTtlMs' | 'nowMs'
  >
): Promise<AuthorizedRoleRequest> => {
  const token = extractBearerToken(authorizationHeader);
  const decodedToken = await verifyFirebaseIdToken(token, {
    fetchImpl: options?.fetchImpl,
    nowMs: options?.nowMs,
  });
  const email = normalizeEmail(typeof decodedToken.email === 'string' ? decodedToken.email : '');
  if (!email) {
    throw new Error('Authenticated user has no email claim.');
  }

  const role = await resolveRoleForEmail(db, email, {
    bearerToken: token,
    decodedToken,
    fetchImpl: options?.fetchImpl,
    throwOnLookupError: true,
    bypassRoleCache: options?.bypassRoleCache,
    roleCacheTtlMs: options?.roleCacheTtlMs,
    nowMs: options?.nowMs,
  });
  if (!allowedRoles.has(role)) {
    throw new Error(`Access denied for role '${role}'.`);
  }

  return {
    email,
    role,
    token: decodedToken,
  };
};
