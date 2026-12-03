import { formatRut, isValidRut } from '@/utils/rutUtils';

export interface SessionProfessionalIdentity {
  uid: string;
  name: string;
  rut: string;
}

const ALLOWED_KEYS = new Set(['uid', 'name', 'rut']);
const RUT_SYNTAX_PATTERN = /^[\d.]+-?[\dkK]$/;

/**
 * Pure boundary validation (keeps `vendor-zod` out of the pre-login `app-bootstrap` chunk
 * since `authLogoutState.ts` imports `clearPendingProfessionalIdentity`).
 */
const parseProfessionalIdentity = (value: unknown): SessionProfessionalIdentity | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== ALLOWED_KEYS.size || keys.some(key => !ALLOWED_KEYS.has(key))) {
    return null;
  }

  const { uid, name, rut } = record;
  if (typeof uid !== 'string' || uid.length < 1 || uid.length > 128 || uid.trim().length === 0) {
    return null;
  }

  if (typeof name !== 'string') {
    return null;
  }
  const trimmedName = name.trim();
  if (trimmedName.length > 160) {
    return null;
  }

  if (typeof rut !== 'string') {
    return null;
  }
  const trimmedRut = rut.trim();
  if (trimmedRut.length > 16 || !RUT_SYNTAX_PATTERN.test(trimmedRut) || !isValidRut(trimmedRut)) {
    return null;
  }

  return {
    uid,
    name: trimmedName,
    rut: formatRut(trimmedRut),
  };
};

let pendingIdentity: SessionProfessionalIdentity | null = null;

const storageKey = (uid: string): string =>
  `hhr_professional_identity_v1.${encodeURIComponent(uid)}`;

/** Editable prefilling hint only; neither authorization nor a professional credential. */
export const captureSessionProfessionalIdentity = (identity: {
  uid: string;
  name: string;
  rut: unknown;
}): void => {
  if (pendingIdentity?.uid !== identity.uid) pendingIdentity = null;
  const parsed = parseProfessionalIdentity(identity);
  if (parsed) pendingIdentity = parsed;
};

export const clearPendingProfessionalIdentity = (): void => {
  pendingIdentity = null;
};

/** Call from an already admitted session, after its storage reconciliation has completed. */
export const readSessionProfessionalIdentity = (
  uid: string
): SessionProfessionalIdentity | null => {
  if (!uid || !uid.trim()) return null;
  if (pendingIdentity?.uid !== uid) pendingIdentity = null;
  if (pendingIdentity) {
    const identity = pendingIdentity;
    pendingIdentity = null;
    try {
      sessionStorage.setItem(storageKey(uid), JSON.stringify(identity));
    } catch {
      // A denied session store must not prevent using the in-memory prefilling hint.
    }
    return { ...identity };
  }
  try {
    const raw = sessionStorage.getItem(storageKey(uid));
    if (!raw) return null;
    const stored: unknown = JSON.parse(raw);
    const parsed = parseProfessionalIdentity(stored);
    if (parsed && parsed.uid === uid) return parsed;
    sessionStorage.removeItem(storageKey(uid));
  } catch {
    // Storage and corrupt hints are optional; the document remains manually editable.
  }
  return null;
};
