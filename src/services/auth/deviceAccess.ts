import type { User } from 'firebase/auth';
import { usesFirebaseGateway } from '@/services/firebase-runtime/firebaseGateway';
import { createAuthError } from './authShared';

type StartResult =
  | { register: true; options: PublicKeyCredentialCreationOptionsJSON }
  | { register: false; options: PublicKeyCredentialRequestOptionsJSON };

function encode(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

export async function exchange<T>(user: User, payload: object): Promise<T> {
  const result = await fetch('/.netlify/functions/device-access', {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + (await user.getIdToken()),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  if (!result.ok) throw new Error();
  return result.json();
}

async function verifyDevice(user: User): Promise<number> {
  const start = await exchange<StartResult>(user, { action: 'start' });
  if (start.register) {
    const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(start.options);
    const credential = await navigator.credentials.create({ publicKey });
    if (
      !(credential instanceof PublicKeyCredential) ||
      !(credential.response instanceof AuthenticatorAttestationResponse)
    )
      throw new Error();
    const key = credential.response.getPublicKey();
    if (!key || credential.response.getPublicKeyAlgorithm() !== -7) throw new Error();
    const { fingerprint } = await exchange<{ fingerprint: string }>(user, {
      action: 'register',
      challenge: start.options.challenge,
      id: credential.id,
      spki: encode(key),
    });
    const digest = await crypto.subtle.digest('SHA-256', key);
    const localFingerprint = Array.from(new Uint8Array(digest), byte =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    if (localFingerprint !== fingerprint) throw new Error();
    throw createAuthError(
      'auth/device-pending',
      'Equipo pendiente de aprobación. Confirma esta huella con el administrador: ' + fingerprint
    );
  }
  const publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(start.options);
  if (!publicKey.allowCredentials?.length) throw new Error();
  const credential = await navigator.credentials.get({ publicKey });
  if (
    !(credential instanceof PublicKeyCredential) ||
    !(credential.response instanceof AuthenticatorAssertionResponse)
  )
    throw new Error();
  const { response } = credential;
  const { expiresAt } = await exchange<{ expiresAt: number }>(user, {
    action: 'verify',
    id: credential.id,
    clientDataJSON: encode(response.clientDataJSON),
    authenticatorData: encode(response.authenticatorData),
    signature: encode(response.signature),
  });
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) throw new Error();
  return expiresAt;
}

// The popup and Firebase observer can resolve the same login concurrently.
const checks = new WeakMap<User, Promise<number>>();

const managed = usesFirebaseGateway();
export const deviceAccessEnabled = managed || import.meta.env.VITE_HHR_DEVICE_ACCESS === 'true';

async function admission(user: User, force: boolean): Promise<number> {
  if (managed && !force) {
    const status = await fetch('/api/hhr-firebase/status', {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    if (!status.ok) throw new Error();
    const flags = await status.json();
    if (flags.device === false) return 0;
    if (flags.device !== true) throw new Error();
  }
  return verifyDevice(user);
}

export async function requireDeviceAccess(user: User, force = false): Promise<void> {
  if (!deviceAccessEnabled && !force) return;
  const existing = checks.get(user);
  if (existing && !force) {
    const expires = await existing;
    if (expires === 0 || expires > Date.now()) return;
  }
  const pending = checks.get(user) === existing ? admission(user, force) : checks.get(user)!;
  checks.set(user, pending);
  try {
    const expires = await pending;
    if (expires !== 0 && expires <= Date.now()) throw new Error();
  } catch (error) {
    if (checks.get(user) === pending) checks.delete(user);
    if ((error as { code?: string }).code === 'auth/device-pending') throw error;
    throw createAuthError(
      'auth/device-denied',
      'No se pudo verificar este equipo. Revisa la red y la llave de seguridad.'
    );
  }
}
