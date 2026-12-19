const net = require('node:net');

/**
 * @typedef {{
 *   ip?: string;
 *   ips?: string[];
 *   headers?: Record<string, string | string[] | undefined>;
 *   get?(headerName: string): string | string[] | undefined;
 *   socket?: { remoteAddress?: string };
 * }} TrustedIpRequestLike
 */

/**
 * Validates and normalizes an IPv4/IPv6 address (unwrapping IPv4-mapped IPv6).
 *
 * @param {unknown} candidate
 * @returns {string}
 */
const normalizeIpAddress = candidate => {
  const raw = String(candidate || '').trim();
  if (!raw) return '';
  const unwrapped = raw.toLowerCase().startsWith('::ffff:') ? raw.slice(7) : raw;
  return net.isIP(unwrapped) ? unwrapped.toLowerCase() : '';
};

/**
 * Extracts the client IP from the rightmost valid hop appended by the trusted proxy
 * (Cloud Run / Google Front End), preventing callers from spoofing leftmost
 * `X-Forwarded-For` entries to evade rate limits or lockouts.
 *
 * @param {TrustedIpRequestLike | null | undefined} req
 * @returns {string}
 */
const extractTrustedClientIp = req => {
  if (!req) return '';
  const forwardedRaw =
    typeof req.get === 'function' ? req.get('x-forwarded-for') : req.headers?.['x-forwarded-for'];
  const forwardedList = Array.isArray(forwardedRaw)
    ? forwardedRaw.join(',')
    : typeof forwardedRaw === 'string'
      ? forwardedRaw
      : '';
  const validHops = forwardedList.split(',').map(normalizeIpAddress).filter(Boolean);
  if (validHops.length > 0) {
    return validHops[validHops.length - 1] || '';
  }
  const expressIps = Array.isArray(req.ips) ? req.ips.map(normalizeIpAddress).filter(Boolean) : [];
  if (expressIps.length > 0) {
    return expressIps[expressIps.length - 1] || '';
  }
  return normalizeIpAddress(req.socket?.remoteAddress) || normalizeIpAddress(req.ip) || '';
};

module.exports = {
  normalizeIpAddress,
  extractTrustedClientIp,
};
