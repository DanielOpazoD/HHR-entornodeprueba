import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { extractTrustedClientIp } = require('../../../functions/lib/http/trustedClientIp.js') as {
  extractTrustedClientIp: (req: unknown) => string;
};
const { resolveRequestClientKey } =
  require('../../../functions/lib/http/santiagoHttpBoundary.js') as {
    resolveRequestClientKey: (req: unknown, uid?: string | null) => string;
  };

describe('trustedClientIp', () => {
  it('uses the rightmost valid proxy hop and ignores client-spoofed leftmost entries', () => {
    const req = {
      headers: { 'x-forwarded-for': '198.51.100.77, not-an-ip, ::ffff:203.0.113.9' },
      ip: '10.0.0.1',
    };
    expect(extractTrustedClientIp(req)).toBe('203.0.113.9');
    expect(resolveRequestClientKey(req)).toBe('ip:203.0.113.9');
    expect(resolveRequestClientKey(req, 'uid-123')).toBe('uid:uid-123');
  });

  it('falls back to req.ips rightmost hop, socket remoteAddress, then req.ip', () => {
    expect(extractTrustedClientIp({ ips: ['198.51.100.1', '203.0.113.42'] })).toBe('203.0.113.42');
    expect(extractTrustedClientIp({ socket: { remoteAddress: '::ffff:192.0.2.5' } })).toBe(
      '192.0.2.5'
    );
    expect(extractTrustedClientIp({ ip: '192.0.2.99' })).toBe('192.0.2.99');
    expect(extractTrustedClientIp({})).toBe('');
  });
});
