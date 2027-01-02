import { createHmac } from 'node:crypto';
import { networkDecision, normalizeAddress } from '../edge-functions/network-access.js';

const endpoint = 'https://southamerica-west1-hhr-pruebas.cloudfunctions.net/deviceAccessSantiago';
const headers = { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' };
const deny = () => new Response('{"error":"Acceso denegado"}', { status: 403, headers });

// The function also checks the platform IP independently of the edge route.
// Only the signed envelope crosses the trust boundary.
export default async function deviceAccess(request, context) {
  const secret = process.env.HHR_DEVICE_BRIDGE_SECRET;
  const origin = process.env.HHR_DEVICE_ORIGIN;
  const authorization = request.headers.get('authorization');
  if (
    request.method !== 'POST' ||
    !origin ||
    request.headers.get('origin') !== origin ||
    new URL(request.url).origin !== origin ||
    !secret ||
    secret.length < 32 ||
    !authorization?.startsWith('Bearer ') ||
    networkDecision(context.ip, 'enforce', process.env.HHR_ALLOWED_IPS) !== 'allow'
  )
    return deny();

  try {
    const body = await request.text();
    if (body.length > 16384) return deny();
    const envelope = JSON.stringify({
      managed: process.env.HHR_NETWORK_MODE === 'managed',
      ip: normalizeAddress(context.ip),
      timestamp: Date.now(),
      authorization,
      payload: JSON.parse(body),
    });
    const signature = createHmac('sha256', secret).update(envelope).digest('hex');
    const result = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-HHR-Signature': signature },
      body: envelope,
      signal: AbortSignal.timeout(15000),
    });
    if (!result.ok) return deny();
    return new Response(await result.text(), { headers });
  } catch {
    return deny();
  }
}
