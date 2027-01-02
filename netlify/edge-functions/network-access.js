// Use only Netlify's connection metadata. Never trust client-supplied forwarding headers.
export function normalizeAddress(value) {
  if (typeof value !== 'string') return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    const parts = value.split('.');
    if (!parts.every(part => String(Number(part)) === part && Number(part) <= 255)) return null;
    const [a, b] = parts.map(Number);
    // An internet-facing peer must have a routable address.
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    )
      return null;
    return value;
  }
  if (!value.includes(':') || !/^[a-f0-9:.]+$/i.test(value)) return null;
  try {
    const host = new URL('https://[' + value + ']').hostname.slice(1, -1);
    const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(host);
    if (!mapped) return /^(::1?$|f[cd]|fe[89ab]|ff)/.test(host) ? null : host;
    return normalizeAddress(
      mapped
        .slice(1)
        .flatMap(part => {
          const number = parseInt(part, 16);
          return [number >> 8, number & 255];
        })
        .join('.')
    );
  } catch {
    return null;
  }
}

export function networkDecision(ip, mode = 'off', configured) {
  if (mode === 'off') return 'off';
  if (!['audit', 'enforce'].includes(mode) || typeof configured !== 'string' || !configured)
    return 'invalid';
  const addresses = configured.split(',').map(item => normalizeAddress(item.trim()));
  if (addresses.some(address => !address)) return 'invalid';
  const client = normalizeAddress(ip);
  return client && addresses.includes(client) ? 'allow' : 'deny';
}

export default async function networkAccess(_request, context) {
  const mode = Netlify.env.get('HHR_NETWORK_MODE') ?? 'off';
  if (mode === 'off') return context.next();
  if (mode === 'managed') {
    const { managedAccess } = await import('./firebase-gateway.js');
    return managedAccess(_request, context, {
      origin: Netlify.env.get('HHR_DEVICE_ORIGIN'),
      secret: Netlify.env.get('HHR_DEVICE_BRIDGE_SECRET'),
      allowedIps: Netlify.env.get('HHR_ALLOWED_IPS'),
    });
  }
  const decision = networkDecision(context.ip, mode, Netlify.env.get('HHR_ALLOWED_IPS'));
  if (mode === 'audit' && decision !== 'invalid') {
    console.info('HHR network audit', decision);
  } else if (decision === 'deny' || decision === 'invalid') {
    return new Response('Acceso restringido al entorno de pruebas.', {
      status: 403,
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': 'text/plain; charset=utf-8',
      },
    });
  }
  return context.next();
}
