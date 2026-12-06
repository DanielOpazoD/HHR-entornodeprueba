import { vi } from 'vitest';

export const HHR_ORIGIN = 'https://hhr-hospitalizados.app';
export const EXTENSION_ORIGIN = `chrome-extension://${'a'.repeat(32)}`;
export const LAB_BASE_URL = 'https://laboratory.example.test';
export const LAB_TOKEN_FIXTURE = 'fixture-laboratory-credential';
export const TEST_UID = 'synthetic-operator';
export const TEST_PROJECT = 'demo-laboratory';
export const LAB_PDF = new Uint8Array(Buffer.from('%PDF-1.4\n\u0000\n%%EOF'));

const TEST_AUTH = 'Bearer fixture-user-credential';

interface RequestOptions {
  method?: string;
  action?: string;
  query?: Record<string, string>;
  origin?: string | null;
  authorization?: string | null;
  contentType?: string;
  body?: unknown;
  rawBody?: Buffer;
}

const createRequest = ({
  method = 'GET',
  action = 'health',
  query,
  origin = HHR_ORIGIN,
  authorization = TEST_AUTH,
  contentType = 'application/json',
  body,
  rawBody,
}: RequestOptions) => {
  const headers = new Headers();
  if (origin) headers.set('Origin', origin);
  if (authorization) headers.set('Authorization', authorization);
  if (contentType) headers.set('Content-Type', contentType);
  return {
    method,
    originalUrl: `/?${new URLSearchParams({ action, ...query })}`,
    body,
    rawBody: rawBody ?? (body === undefined ? undefined : Buffer.from(JSON.stringify(body))),
    ip: '192.0.2.5',
    get: (name: string) => headers.get(name) ?? undefined,
  };
};

const createResponse = () => {
  const headers = new Headers();
  let body: unknown;
  const response = {
    headers,
    statusCode: 200,
    status(code: number) {
      response.statusCode = code;
      return response;
    },
    set(name: string | Record<string, string>, value = '') {
      if (typeof name === 'string') headers.set(name, value);
      else for (const [key, entry] of Object.entries(name)) headers.set(key, entry);
      return response;
    },
    type(value: string) {
      return response.set('Content-Type', value);
    },
    json(payload: unknown) {
      response.type('application/json');
      return response.send(payload);
    },
    send(payload: unknown) {
      body = payload;
      return response;
    },
    end() {
      return response.send(undefined);
    },
    get body() {
      return body;
    },
  };
  return response;
};

export const upstreamJson = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const createLabProxyHarness = (
  factory: (
    dependencies: ReturnType<typeof createDependencies>
  ) => (
    req: ReturnType<typeof createRequest>,
    res: ReturnType<typeof createResponse>
  ) => Promise<unknown>
) => {
  const dependencies = createDependencies();
  const handler = factory(dependencies);
  return {
    ...dependencies,
    call: async (options: RequestOptions = {}) => {
      const res = createResponse();
      await handler(createRequest(options), res);
      return res;
    },
  };
};

const createDependencies = () => ({
  verifyIdToken: vi.fn(
    async (
      _token: string
    ): Promise<{
      uid: string;
      sub?: string;
      aud?: string;
      email: string;
    }> => ({ uid: TEST_UID, sub: TEST_UID, aud: TEST_PROJECT, email: 'fixture@example.test' })
  ),
  resolveRoleForEmail: vi.fn(async () => 'viewer'),
  getProxyConfig: vi.fn((): { baseUrl: string; token: string } | null => ({
    baseUrl: LAB_BASE_URL,
    token: LAB_TOKEN_FIXTURE,
  })),
  fetchImpl: vi.fn(async (_url: string, _options: RequestInit) => upstreamJson({ success: true })),
  logRequest: vi.fn(),
});
