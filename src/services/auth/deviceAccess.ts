import type { User } from 'firebase/auth';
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

async function exchange<T>(user: User, payload: object): Promise<T> {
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

export const deviceAccessEnabled = import.meta.env.VITE_HHR_DEVICE_ACCESS === 'true';

export async function requireDeviceAccess(user: User): Promise<void> {
  if (!deviceAccessEnabled) return;
  const existing = checks.get(user);
  if (existing && (await existing) > Date.now()) return;
  const pending = checks.get(user) === existing ? verifyDevice(user) : checks.get(user)!;
  checks.set(user, pending);
  try {
    if ((await pending) <= Date.now()) throw new Error();
  } catch (error) {
    if (checks.get(user) === pending) checks.delete(user);
    if ((error as { code?: string }).code === 'auth/device-pending') throw error;
    throw createAuthError(
      'auth/device-denied',
      'No se pudo verificar este equipo. Revisa la red y la llave de seguridad.'
    );
  }
}
