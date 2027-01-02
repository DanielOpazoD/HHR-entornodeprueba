// Use only Netlify's connection metadata. Never trust client-supplied forwarding headers.
export function normalizeAddress(value) {
  if (typeof value !== 'string') return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    const parts = value.split('.');
    return parts.every(part => String(Number(part)) === part && Number(part) <= 255) ? value : null;
  }
  if (!value.includes(':') || !/^[a-f0-9:.]+$/i.test(value)) return null;
  try {
    const host = new URL('https://[' + value + ']').hostname.slice(1, -1);
    const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(host);
    if (!mapped) return host;
    return mapped
      .slice(1)
      .flatMap(part => {
        const number = parseInt(part, 16);
        return [number >> 8, number & 255];
      })
      .join('.');
  } catch {
    return null;
  }
}

export function networkDecision(ip, mode, configured) {
  if (mode === 'off') return 'off';
  if (!['audit', 'enforce'].includes(mode) || !configured) return 'invalid';
  const addresses = configured.split(',').map(item => normalizeAddress(item.trim()));
  if (addresses.some(address => !address)) return 'invalid';
  const client = normalizeAddress(ip);
  return client && addresses.includes(client) ? 'allow' : 'deny';
}

export default async function networkAccess(_request, context) {
  const mode = Netlify.env.get('HHR_NETWORK_MODE');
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
