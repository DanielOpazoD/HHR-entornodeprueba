import type { User } from 'firebase/auth';
import {
  guardAuthoringSession,
  type AuthoringSessionGuard,
} from '@/services/session/authoringSession';
import { defaultAuthRuntime, type AuthRuntime } from '@/services/firebase-runtime/authRuntime';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { isE2ERuntimeEnabled } from '@/shared/runtime/e2eRuntime';
import { callCudyrFunction, type CudyrFunctionEndpoint } from '@/services/cudyr/cudyrFunctionsCall';
import { normalizeDailyRecordAuthorityError } from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';
import type {
  CorrectCudyrDischargeRequest,
  CorrectCudyrDischargeResult,
  ReadCudyrDischargesRequest,
  ReadCudyrDischargesResult,
  ReadCudyrDischargeAuditRequest,
  ReadCudyrDischargeAuditResult,
} from '@/types/domain/cudyrDischarge';

const DEFAULT_SESSION_CHANGED_MESSAGE =
  'La sesión cambió; vuelva a abrir la verificación del alta real.';

const extractOwnerUid = (ownerKey: string | null | undefined): string | null =>
  ownerKey && ownerKey.startsWith('user:') ? ownerKey.slice('user:'.length) : null;

const decodeBase64UrlUtf8 = (segment: string): string => {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  const bytes =
    typeof atob === 'function'
      ? Uint8Array.from(atob(padded), char => char.charCodeAt(0))
      : Buffer.from(padded, 'base64');
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
};

const isExactNonBlankUid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

const parseJwtIdentityClaims = (
  token: string
): { kind: 'verified'; uid: string } | { kind: 'invalid' } => {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return { kind: 'invalid' };
  try {
    const decoded = decodeBase64UrlUtf8(parts[1]);
    const parsed = JSON.parse(decoded) as { user_id?: unknown; sub?: unknown };
    if (
      (parsed.user_id !== undefined && !isExactNonBlankUid(parsed.user_id)) ||
      (parsed.sub !== undefined && !isExactNonBlankUid(parsed.sub))
    ) {
      return { kind: 'invalid' };
    }
    const userId = parsed.user_id ?? '';
    const sub = parsed.sub ?? '';
    if (!userId && !sub) return { kind: 'invalid' };
    if (userId && sub && userId !== sub) return { kind: 'invalid' };
    return { kind: 'verified', uid: userId || sub };
  } catch {
    return { kind: 'invalid' };
  }
};

export interface BindDischargeAuthorGuardOptions {
  openedFirebaseUser?: User | null;
  openedFirebaseUid?: string | null;
  expectedUid?: string | null;
  authRuntime?: Pick<AuthRuntime, 'getCurrentUser'>;
  allowMissingAuth?: boolean;
  message?: string;
}

export interface BoundDischargeAuthorGuard extends AuthoringSessionGuard {
  /** Bound Firebase Auth UID captured when the guard was created, or null in E2E demo mode. */
  readonly boundFirebaseUid: string | null;
  /** Synchronous validator run right before `fetchImpl` sends the HTTP request. */
  readonly validateDispatchHeaders: (headers: Record<string, string>) => void;
}

/**
 * Binds an authoring session guard to the exact live Firebase Auth user as well as HHR's admitted
 * owner. Rejects missing Firebase authentication outside E2E demo mode, blocks user swaps or
 * sign-out before and during Firebase SDK's async `makeAuthHeaders()`, and validates the outgoing
 * `Authorization: Bearer` header right before network dispatch.
 */
const hasBootstrapAuthOverride = (): boolean =>
  isE2ERuntimeEnabled() &&
  typeof window !== 'undefined' &&
  Boolean(window.localStorage?.getItem('hhr_e2e_bootstrap_user'));

export const bindDischargeAuthorGuard = (
  guard: AuthoringSessionGuard,
  options: BindDischargeAuthorGuardOptions = {}
): BoundDischargeAuthorGuard => {
  const authRuntime = options.authRuntime ?? defaultAuthRuntime;
  const allowMissingAuth = options.allowMissingAuth ?? hasBootstrapAuthOverride();
  const message = options.message ?? DEFAULT_SESSION_CHANGED_MESSAGE;
  const ownerUid = extractOwnerUid(guard.session.ownerKey);
  const openedUser =
    options.openedFirebaseUser !== undefined
      ? options.openedFirebaseUser
      : authRuntime.getCurrentUser();
  const openedFirebaseUid =
    options.openedFirebaseUid !== undefined ? options.openedFirebaseUid : (openedUser?.uid ?? null);
  const canonicalAuthorUid = ownerUid || options.expectedUid || openedFirebaseUid || null;

  const actorMatches = (): boolean => {
    const liveUser = authRuntime.getCurrentUser();
    const liveUid = liveUser?.uid ?? null;
    if (!allowMissingAuth && (!openedFirebaseUid || !liveUid)) return false;
    if (openedFirebaseUid && liveUid !== openedFirebaseUid) return false;
    if (liveUid && canonicalAuthorUid && liveUid !== canonicalAuthorUid) return false;
    return true;
  };

  const check = () => {
    guard.check();
    if (!actorMatches()) throw new Error(message);
  };

  const validateDispatchHeaders = (headers: Record<string, string>) => {
    check();
    if (allowMissingAuth) return;
    const authHeader = headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) throw new Error(message);
    const parsed = parseJwtIdentityClaims(token);
    const expectedUid = openedFirebaseUid || canonicalAuthorUid;
    if (parsed.kind !== 'verified' || !expectedUid || parsed.uid !== expectedUid) {
      throw new Error(message);
    }
  };

  return {
    session: guard.session,
    boundFirebaseUid: openedFirebaseUid,
    isCurrent: () => guard.isCurrent() && actorMatches(),
    check,
    validateDispatchHeaders,
  };
};

const isBoundDischargeGuard = (
  guard: AuthoringSessionGuard | undefined
): guard is BoundDischargeAuthorGuard =>
  Boolean(guard && 'validateDispatchHeaders' in guard && 'boundFirebaseUid' in guard);

/** Each call carries the authoring guard of the session that opened or triggered the operation. */
const call = <Request, Result>(
  endpoint: CudyrFunctionEndpoint,
  request: Request,
  guard: AuthoringSessionGuard = guardAuthoringSession(),
  validateDispatchHeaders?: (headers: Record<string, string>) => void
) =>
  callCudyrFunction<Result, Request>(
    endpoint,
    request,
    guard,
    validateDispatchHeaders ? { validateDispatchHeaders } : undefined
  ).catch((error: unknown) => {
    throw normalizeDailyRecordAuthorityError(error);
  });
export const correctCudyrDischarge = (
  request: CorrectCudyrDischargeRequest,
  guard?: AuthoringSessionGuard,
  options?: BindDischargeAuthorGuardOptions
) => {
  if (!resolveAccreditedClinicalEpisodeId({ clinicalEpisodeId: request.clinicalEpisodeId })) {
    return Promise.reject(
      new Error('El episodio no tiene identificador acreditado para registrar alta real.')
    );
  }
  const boundGuard =
    isBoundDischargeGuard(guard) && !options
      ? guard
      : bindDischargeAuthorGuard(guard ?? guardAuthoringSession(), options);
  const wireRequest: CorrectCudyrDischargeRequest =
    boundGuard.boundFirebaseUid && !request.expectedActorUid
      ? { ...request, expectedActorUid: boundGuard.boundFirebaseUid }
      : request;
  return call<CorrectCudyrDischargeRequest, CorrectCudyrDischargeResult>(
    'archiveCudyrHistory',
    wireRequest,
    boundGuard,
    boundGuard.validateDispatchHeaders
  );
};
export const readCudyrDischarges = (request: ReadCudyrDischargesRequest) =>
  call<ReadCudyrDischargesRequest, ReadCudyrDischargesResult>('readCudyrHistory', request);
export const readCudyrDischargeAudit = (request: ReadCudyrDischargeAuditRequest) =>
  call<ReadCudyrDischargeAuditRequest, ReadCudyrDischargeAuditResult>('readCudyrHistory', request);
