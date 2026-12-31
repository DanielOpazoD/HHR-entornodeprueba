// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_POLICY,
  createEloisaExtensionPolicyHandler,
  sanitizePublicPolicy,
} from '../../../functions/lib/extension/eloisaExtensionPolicyFunction';

const mockRes = () => {
  const headers: Record<string, string> = {};
  let statusCode = 0;
  let body: unknown;
  const res = {
    headersSent: false,
    set: vi.fn((field: string | Record<string, string>, value?: string) => {
      if (typeof field === 'string') headers[field] = String(value);
      else Object.assign(headers, field);
      return res;
    }),
    status: vi.fn((code: number) => {
      statusCode = code;
      return res;
    }),
    json: vi.fn((payload: unknown) => {
      body = payload;
      res.headersSent = true;
      return res;
    }),
    end: vi.fn(() => {
      res.headersSent = true;
      return res;
    }),
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    headers,
  };
  return res;
};

describe('eloisaExtensionPolicySantiago', () => {
  it('returns default 0-PHI boolean policy when document does not exist yet', async () => {
    const handler = createEloisaExtensionPolicyHandler({
      getFirestore: () => ({
        doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }),
      }),
    });
    const res = mockRes();
    await handler({ method: 'GET', headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(DEFAULT_POLICY);
    expect(res.headers['Cache-Control']).toContain('max-age=60');
  });

  it('strips updatedByUid and unknown fields, returning strictly boolean modules per role', async () => {
    const handler = createEloisaExtensionPolicyHandler({
      getFirestore: () => ({
        doc: () => ({
          get: async () => ({
            exists: true,
            data: () => ({
              schemaVersion: 1,
              revision: 7,
              minVersion: '0.48.976',
              updatedByUid: 'secret-admin-uid',
              extraScript: 'should-be-stripped',
              medical: {
                worklists: true,
                chart: true,
                evolution: false,
                treatment: true,
                exams: true,
                documents: true,
                nursing: false,
                injected: true,
              },
              nursing: {
                worklists: true,
                chart: true,
                evolution: false,
                treatment: false,
                exams: true,
                documents: true,
                nursing: true,
              },
              unknown: {
                worklists: false,
                chart: false,
                evolution: false,
                treatment: false,
                exams: false,
                documents: false,
                nursing: false,
              },
            }),
          }),
        }),
      }),
    });
    const res = mockRes();
    await handler({ method: 'GET', headers: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      schemaVersion: 1,
      revision: 7,
      minVersion: '0.48.976',
      medical: {
        worklists: true,
        chart: true,
        evolution: false,
        treatment: true,
        exams: true,
        documents: true,
        nursing: false,
      },
      nursing: {
        worklists: true,
        chart: true,
        evolution: false,
        treatment: false,
        exams: true,
        documents: true,
        nursing: true,
      },
      unknown: {
        worklists: false,
        chart: false,
        evolution: false,
        treatment: false,
        exams: false,
        documents: false,
        nursing: false,
      },
    });
    expect(JSON.stringify(res.body)).not.toContain('secret-admin-uid');
    expect(JSON.stringify(res.body)).not.toContain('extraScript');
  });

  it('rejects non-GET methods with 405 and falls back safely on malformed fields', async () => {
    const handler = createEloisaExtensionPolicyHandler({
      getFirestore: () => ({
        doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }),
      }),
    });
    const res = mockRes();
    await handler({ method: 'POST', headers: {} }, res);
    expect(res.statusCode).toBe(405);
    expect(sanitizePublicPolicy({ revision: -1, medical: { evolution: 'nope' } })).toEqual(
      DEFAULT_POLICY
    );
  });
});
