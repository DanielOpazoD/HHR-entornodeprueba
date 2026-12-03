export const APP_SHELL_PRECACHE_URL = '/index.html';

/**
 * Navigation prefixes that must bypass the precached SPA shell and stay on
 * NetworkFirst because they either hit server endpoints or carry route-specific
 * Netlify security headers (e.g. OpenCV WASM CSP on `/documentos/escanear-demo*`).
 */
const NETWORK_FIRST_NAVIGATION_PREFIXES = [
  '/api/',
  '/.netlify/',
  '/documentos/escanear-demo',
  '/offline.html',
] as const;

const STATIC_FILE_EXTENSION_PATTERN = /\/[^/?]+\.[^/?]+$/;

export const isAppShellPrecacheNavigation = (
  url: Pick<URL, 'origin' | 'pathname'>,
  request: Pick<Request, 'mode'>,
  swOrigin: string
): boolean => {
  if (request.mode !== 'navigate') {
    return false;
  }

  if (url.origin !== swOrigin) {
    return false;
  }

  if (
    NETWORK_FIRST_NAVIGATION_PREFIXES.some(
      prefix => url.pathname === prefix || url.pathname.startsWith(prefix)
    )
  ) {
    return false;
  }

  if (STATIC_FILE_EXTENSION_PATTERN.test(url.pathname)) {
    return false;
  }

  return true;
};
