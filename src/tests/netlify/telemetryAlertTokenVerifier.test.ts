import { describe, expect, it, vi } from 'vitest';
import {
  createAlertTokenVerifier,
  extractBearerToken,
  resolveTelemetryProjectId,
} from '../../../netlify/functions/lib/telemetry-alerts/tokenVerifier';

const encodeSegment = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

describe('telemetry alert token verifier', () => {
  it('extracts only strict Bearer tokens and resolves project id defaults', () => {
    expect(extractBearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
    expect(extractBearerToken('Basic abc')).toBeNull();
    expect(extractBearerToken('Bearer a b')).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();
    expect(resolveTelemetryProjectId({ VITE_FIREBASE_PROJECT_ID: 'demo-proj' })).toBe('demo-proj');
    expect(resolveTelemetryProjectId({})).toBe('hhr-pruebas');
  });

  it('rejects missing, non-RS256, wrong-audience, wrong-issuer, expired, or unverified tokens without throwing', async () => {
    const nowMs = Date.parse('2026-11-15T12:00:00.000Z');
    const nowSec = Math.floor(nowMs / 1000);
    const fetchImpl = vi.fn(async () => new Response('unavailable', { status: 500 }));
    const verify = createAlertTokenVerifier({
      projectId: 'hhr-pruebas',
      now: () => nowMs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(await verify(undefined)).toBe(false);
    expect(await verify('Bearer not-a-jwt')).toBe(false);

    const noneAlg = `${encodeSegment({ alg: 'none', kid: 'k1' })}.${encodeSegment({
      aud: 'hhr-pruebas',
      iss: 'https://securetoken.google.com/hhr-pruebas',
      sub: 'uid-1',
      exp: nowSec + 300,
      iat: nowSec - 10,
    })}.sig`;
    expect(await verify(`Bearer ${noneAlg}`)).toBe(false);

    const wrongAud = `${encodeSegment({ alg: 'RS256', kid: 'k1' })}.${encodeSegment({
      aud: 'other-project',
      iss: 'https://securetoken.google.com/hhr-pruebas',
      sub: 'uid-1',
      exp: nowSec + 300,
      iat: nowSec - 10,
    })}.sig`;
    expect(await verify(`Bearer ${wrongAud}`)).toBe(false);

    const expired = `${encodeSegment({ alg: 'RS256', kid: 'k1' })}.${encodeSegment({
      aud: 'hhr-pruebas',
      iss: 'https://securetoken.google.com/hhr-pruebas',
      sub: 'uid-1',
      exp: nowSec - 1,
      iat: nowSec - 600,
    })}.sig`;
    expect(await verify(`Bearer ${expired}`)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();

    const structurallyValid = `${encodeSegment({ alg: 'RS256', kid: 'k1' })}.${encodeSegment({
      aud: 'hhr-pruebas',
      iss: 'https://securetoken.google.com/hhr-pruebas',
      sub: 'uid-1',
      exp: nowSec + 300,
      iat: nowSec - 10,
    })}.forged-sig`;
    expect(await verify(`Bearer ${structurallyValid}`)).toBe(false);
    expect(fetchImpl).toHaveBeenCalled();

    fetchImpl.mockClear();
    const unauthorizedRole = `${encodeSegment({ alg: 'RS256', kid: 'k1' })}.${encodeSegment({
      aud: 'hhr-pruebas',
      iss: 'https://securetoken.google.com/hhr-pruebas',
      sub: 'uid-2',
      role: 'unauthorized',
      exp: nowSec + 300,
      iat: nowSec - 10,
    })}.sig`;
    expect(await verify(`Bearer ${unauthorizedRole}`)).toBe(false);

    const expiredManagedSession = `${encodeSegment({ alg: 'RS256', kid: 'k1' })}.${encodeSegment({
      aud: 'hhr-pruebas',
      iss: 'https://securetoken.google.com/hhr-pruebas',
      sub: 'hhrn_11111111-1111-4111-8111-111111111111',
      hhrAccountVersion: 2,
      role: 'nurse_hospital',
      auth_time: nowSec - 43_201,
      exp: nowSec + 300,
      iat: nowSec - 10,
    })}.sig`;
    expect(await verify(`Bearer ${expiredManagedSession}`)).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
