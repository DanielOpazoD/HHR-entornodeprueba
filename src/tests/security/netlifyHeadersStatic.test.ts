import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const netlifyToml = readFileSync('netlify.toml', 'utf-8');
const offlineHtml = readFileSync('public/offline.html', 'utf-8');
const indexHtml = readFileSync('index.html', 'utf-8');

const extractHeaderBlock = (content: string, route: string): string => {
  const marker = `for = "${route}"`;
  const markerIndex = content.indexOf(marker);
  if (markerIndex < 0) return '';
  const nextBlockIndex = content.indexOf('[[headers]]', markerIndex);
  return content.slice(markerIndex, nextBlockIndex < 0 ? content.length : nextBlockIndex);
};

describe('netlify security headers', () => {
  it('proxies only fixed public Moa data routes before the SPA without relaxing CSP', () => {
    const spa = netlifyToml.indexOf('from = "/*"');
    for (const route of ['/moa-library/catalog.json', '/moa-library/assets/:file']) {
      const position = netlifyToml.indexOf(`from = "${route}"`);
      expect(position).toBeGreaterThanOrEqual(0);
      expect(position).toBeLessThan(spa);
    }
    expect(netlifyToml).toContain(
      'to = "https://raw.githubusercontent.com/DanielOpazoD/Moa-HHR/moa-catalog/catalog.json"'
    );
    expect(netlifyToml).toContain(
      'to = "https://raw.githubusercontent.com/DanielOpazoD/Moa-HHR/moa-catalog/assets/:file"'
    );
    const shell = extractHeaderBlock(netlifyToml, '/*');
    expect(shell).not.toContain('raw.githubusercontent.com');
    expect(shell).toContain("connect-src 'self' blob: https://apis.google.com");
  });

  it('keeps CSP compatible with Google Auth (fonts bundled locally)', () => {
    expect(netlifyToml).toContain('Content-Security-Policy');
    expect(netlifyToml).toContain('https://apis.google.com');
    expect(netlifyToml).toContain('https://accounts.google.com');
    expect(netlifyToml).toContain('https://www.gstatic.com');
    expect(netlifyToml).toContain('https://*.cloudfunctions.net');
    expect(netlifyToml).toContain("worker-src 'self' blob:");
    expect(netlifyToml).not.toContain('https://generativelanguage.googleapis.com');
    expect(netlifyToml).not.toContain('https://fonts.googleapis.com');
    expect(netlifyToml).not.toContain('https://fonts.gstatic.com');
    expect(netlifyToml).not.toContain('accounts.google.com/gsi');
    for (const route of ['/*', '/documentos/escanear-demo*']) {
      expect(extractHeaderBlock(netlifyToml, route)).toContain("style-src 'self' 'unsafe-inline';");
    }
  });

  it('keeps the SPA shell and offline fallback strict without inline scripts or third-party IP lookup', () => {
    const offlineHeaders = extractHeaderBlock(netlifyToml, '/offline.html');

    expect(netlifyToml).toContain(
      "script-src 'self' https://apis.google.com https://www.gstatic.com https://accounts.google.com https://www.google.com/recaptcha/;"
    );
    expect(netlifyToml).toContain('https://www.google.com/recaptcha/');
    expect(netlifyToml).not.toContain('api.ipify.org');
    expect(netlifyToml).toContain('for = "/offline.html"');
    expect(offlineHeaders).toContain("script-src 'self';");
    expect(offlineHeaders).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(offlineHeaders).not.toContain('https:;');
    expect(offlineHtml).toContain('<script src="/offline-retry.js"></script>');
    expect(offlineHtml).not.toContain('onclick=');
    expect(offlineHtml).not.toContain('<script>');
    expect(indexHtml).toContain('<script src="/startup-surface.js"></script>');
    expect(indexHtml).not.toContain('<script>\n');
  });

  it('isolates document scanner camera and WebAssembly permissions to its public route', () => {
    const scannerMarkerIndex = netlifyToml.indexOf('for = "/documentos/escanear-demo*"');
    const workerMarkerIndex = netlifyToml.indexOf('for = "/document-scanner/jscanify-worker.js"');
    const catchAllMarkerIndex = netlifyToml.indexOf('for = "/*"');
    const scannerHeaders = extractHeaderBlock(netlifyToml, '/documentos/escanear-demo*');
    const workerHeaders = extractHeaderBlock(netlifyToml, '/document-scanner/jscanify-worker.js');

    expect(scannerMarkerIndex).toBeGreaterThanOrEqual(0);
    expect(workerMarkerIndex).toBeGreaterThanOrEqual(0);
    expect(catchAllMarkerIndex).toBeGreaterThanOrEqual(0);
    expect(scannerMarkerIndex).toBeGreaterThan(catchAllMarkerIndex);
    expect(workerMarkerIndex).toBeGreaterThan(catchAllMarkerIndex);
    expect(netlifyToml).toContain('Permissions-Policy = "camera=(),');
    expect(scannerHeaders).toContain('Permissions-Policy = "camera=(self),');
    expect(scannerHeaders).toContain(
      "script-src 'self' blob: 'wasm-unsafe-eval' https://cdn.jsdelivr.net"
    );
    expect(scannerHeaders).toContain("worker-src 'self' blob: data:");
    expect(workerHeaders).toContain("script-src blob: 'unsafe-eval' 'wasm-unsafe-eval'");
    expect(workerHeaders).toContain('Cache-Control = "no-cache"');
    expect(workerHeaders).not.toContain('Permissions-Policy = "camera=(self),');
    expect(workerHeaders).not.toContain("worker-src 'self' blob: data:");
    expect(scannerHeaders).toContain('X-Content-Type-Options = "nosniff"');
    expect(scannerHeaders).toContain('Strict-Transport-Security');
  });

  it('keeps COOP mode compatible with popup login flow and applies DICOM worker CSP after shell', () => {
    expect(netlifyToml).toContain('Cross-Origin-Opener-Policy = "unsafe-none"');
    const worker = '/assets/decodeImageFrameWorker-*.js';
    expect(netlifyToml.indexOf(`for = "${worker}"`)).toBeGreaterThan(
      netlifyToml.indexOf('for = "/*"')
    );
    const shell = extractHeaderBlock(netlifyToml, '/*');
    const codec = extractHeaderBlock(netlifyToml, worker);
    expect(shell).not.toContain("'unsafe-eval'");
    expect(shell).not.toContain("'wasm-unsafe-eval'");
    expect(codec).toContain("script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'");
    expect(codec).toContain("connect-src 'self'");
    expect(codec).toContain("default-src 'none'");
  });

  it('keeps SPA rewrite, no-cache SW entrypoints and SWR caching for non-hashed public assets', () => {
    expect(netlifyToml).toContain('[[redirects]]');
    expect(netlifyToml).toContain('from = "/*"');
    expect(netlifyToml).toContain('to = "/index.html"');
    expect(netlifyToml).toContain('status = 200');

    expect(netlifyToml).toContain('for = "/sw.js"');
    expect(netlifyToml).toContain('for = "/service-worker.js"');
    expect(netlifyToml).toContain('for = "/registerSW.js"');
    expect(netlifyToml).toContain('Cache-Control = "no-cache, no-store, must-revalidate"');

    for (const route of [
      '/vendor/*',
      '/images/*',
      '/avatars/*',
      '/data/*',
      '/moa-library/assets/*',
    ]) {
      const headers = extractHeaderBlock(netlifyToml, route);
      expect(headers, route).toContain(
        'Cache-Control = "public, max-age=604800, stale-while-revalidate=2592000"'
      );
      expect(headers, route).not.toContain('immutable');
    }

    const docsHeaders = extractHeaderBlock(netlifyToml, '/docs/*');
    expect(docsHeaders).toContain(
      'Cache-Control = "public, max-age=3600, stale-while-revalidate=86400"'
    );
    expect(docsHeaders).not.toContain('immutable');

    expect(extractHeaderBlock(netlifyToml, '/index.html')).toContain('Cache-Control = "no-cache"');
    expect(extractHeaderBlock(netlifyToml, '/version.json')).toContain(
      'Cache-Control = "no-cache, no-store, must-revalidate"'
    );
    expect(extractHeaderBlock(netlifyToml, '/runtime-contract.json')).toContain(
      'Cache-Control = "no-cache, no-store, must-revalidate"'
    );
    expect(extractHeaderBlock(netlifyToml, '/release-assets.json')).toContain(
      'Cache-Control = "no-cache, no-store, must-revalidate"'
    );
  });
});
