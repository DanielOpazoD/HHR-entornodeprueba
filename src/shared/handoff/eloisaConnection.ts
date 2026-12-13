export const eloisaConnectionPath = '/conectar-entrega-turno';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validChallenge = /^[a-f0-9]{64}$/;

export interface HandoffConnectionRequest {
  requestId: string;
  deviceId: string;
  challenge: string;
  registerDevice: boolean;
}

export function readHandoffConnection(request: unknown): HandoffConnectionRequest | null {
  if (!request || typeof request !== 'object') return null;
  const { requestId, deviceId, challenge, registerDevice } = request as Record<string, unknown>;
  return typeof requestId === 'string' &&
    uuid.test(requestId) &&
    typeof deviceId === 'string' &&
    uuid.test(deviceId) &&
    typeof challenge === 'string' &&
    validChallenge.test(challenge)
    ? { requestId, deviceId, challenge, registerDevice: registerDevice === '1' }
    : null;
}

export function readConnectionFragment() {
  if (typeof window === 'undefined' || window.location.pathname !== eloisaConnectionPath)
    return null;
  return readHandoffConnection(
    Object.fromEntries(new URLSearchParams(window.location.hash.slice(1)))
  );
}
