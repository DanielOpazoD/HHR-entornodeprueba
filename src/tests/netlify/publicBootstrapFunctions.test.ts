// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handler as firebaseConfigHandler } from '../../../netlify/functions/firebase-config.js';
import { handler as runtimeContractHandler } from '../../../netlify/functions/runtime-contract.js';

describe('public Netlify bootstrap functions edge caching and region', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('emits Netlify Edge CDN cache headers on 200 firebase-config responses and no-store on 500', async () => {
    vi.stubEnv('VITE_FIREBASE_API_KEY', 'public-api-key');
    vi.stubEnv('VITE_FIREBASE_API_KEY_B64', '');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'hhr-pruebas');
    vi.stubEnv('VITE_FIREBASE_APP_ID', '1:123:web:abc');

    const okResponse = await firebaseConfigHandler();
    expect(okResponse.statusCode).toBe(200);
    expect(okResponse.headers['Cache-Control']).toBe('no-cache');
    expect(okResponse.headers['Netlify-CDN-Cache-Control']).toContain('max-age=300');
    expect(okResponse.headers['CDN-Cache-Control']).toContain('stale-while-revalidate=86400');

    vi.stubEnv('VITE_FIREBASE_API_KEY', '');
    const errorResponse = await firebaseConfigHandler();
    expect(errorResponse.statusCode).toBe(500);
    expect(errorResponse.headers['Cache-Control']).toBe('no-cache, no-store, must-revalidate');
    expect(errorResponse.headers['Netlify-CDN-Cache-Control']).toBeUndefined();
  });

  it('emits Netlify Edge CDN cache headers on 200 runtime-contract responses', async () => {
    const response = await runtimeContractHandler();
    expect(response.statusCode).toBe(200);
    expect(response.headers['Cache-Control']).toBe('no-cache');
    expect(response.headers['Netlify-CDN-Cache-Control']).toContain('max-age=60');
    expect(response.headers['CDN-Cache-Control']).toContain('stale-while-revalidate=3600');
  });

  it('pins user-facing bootstrap and clinical HTTP functions to São Paulo (gru) in netlify.toml', () => {
    const toml = readFileSync('netlify.toml', 'utf8');
    for (const fn of [
      'firebase-config',
      'runtime-contract',
      'mmrad-dicom',
      'mmrad-search',
      'exalab-proxy',
      'syslab-proxy',
      'prescription-image-proxy',
      'send-census-email',
      'send-fuga-notification',
      'cie10-ai-search',
      'clinical-document-ai-import',
      'clinical-attachment-name-suggestion',
      'admin-ai-provider-status',
      'admin-ai-provider-test',
      'operational-telemetry',
    ]) {
      expect(toml).toMatch(new RegExp(`\\[functions\\."${fn}"\\]\\s+region = "gru"`));
    }
  });
});
