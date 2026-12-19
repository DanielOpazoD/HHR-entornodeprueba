import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handler as firebaseConfigHandler } from '../../../netlify/functions/firebase-config.js';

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
    expect(okResponse.headers['X-Content-Type-Options']).toBe('nosniff');
    expect(okResponse.headers['Referrer-Policy']).toBe('no-referrer');
    expect(okResponse.headers['Netlify-CDN-Cache-Control']).toContain('max-age=300');
    expect(okResponse.headers['CDN-Cache-Control']).toContain('stale-while-revalidate=86400');

    const postResponse = await firebaseConfigHandler({ httpMethod: 'POST' });
    expect(postResponse.statusCode).toBe(405);
    expect(postResponse.headers['Allow']).toBe('GET, HEAD');
    expect(postResponse.headers['X-Content-Type-Options']).toBe('nosniff');

    vi.stubEnv('VITE_FIREBASE_API_KEY', '');
    const errorResponse = await firebaseConfigHandler();
    expect(errorResponse.statusCode).toBe(500);
    expect(errorResponse.headers['Cache-Control']).toBe('no-cache, no-store, must-revalidate');
    expect(errorResponse.headers['Netlify-CDN-Cache-Control']).toBeUndefined();
  });

  it('pins remaining Netlify bootstrap and operational HTTP functions to São Paulo (gru) in netlify.toml', () => {
    const toml = readFileSync('netlify.toml', 'utf8');
    for (const fn of ['firebase-config', 'operational-telemetry', 'eloisa-drift-alert']) {
      expect(toml).toMatch(new RegExp(`\\[functions\\."${fn}"\\]\\s+region = "gru"`));
    }
  });
});
