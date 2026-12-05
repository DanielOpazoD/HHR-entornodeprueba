import { describe, expect, it, vi } from 'vitest';
import { createEloisaDriftAlertHandler } from '../../../netlify/functions/eloisa-drift-alert';
import {
  analyzeDriftWithAI,
  createBlobDriftDedupeStore,
  driftDedupeStoreName,
  formatDriftAlertEmail,
  resolveDriftMailbox,
  type DriftDedupeRecord,
  type DriftDedupeStore,
} from '../../../netlify/functions/lib/eloisa-drift/delivery';
import {
  buildDriftFingerprint,
  DRIFT_SCHEMA,
  isAllowedDriftOrigin,
  validateEloisaDriftPayload,
  verifyBearerToken,
} from '../../../netlify/functions/lib/eloisa-drift/schema';

const makeValidPayload = (overrides: Record<string, unknown> = {}) => ({
  schema: DRIFT_SCHEMA,
  phiFree: true,
  capturedAt: '2026-12-05T18:00:00.000Z',
  extensionVersion: '0.48.398',
  eloisaBuildId: 'build-abc123',
  failureCode: 'webpack_drift',
  target: 'worklist-medical',
  routePattern: '/dashboard/encounter-list',
  viewport: '1440x900',
  domSignals: {
    hasAppBar: true,
    hasMain: true,
    hasTablist: true,
    hasSearchInput: true,
    hasTable: true,
    tabIds: ['tab-medico'],
    sectionIds: ['sec-censo'],
  },
  skeleton: '<main><table class="MuiTable-root"></table></main>',
  ...overrides,
});

const makeMemoryDedupeStore = (): DriftDedupeStore & {
  records: Map<string, DriftDedupeRecord>;
} => {
  const records = new Map<string, DriftDedupeRecord>();
  const fakeBlobStore = {
    async get(key: string) {
      return records.get(key) ?? null;
    },
    async setJSON(key: string, value: unknown, options?: { onlyIfNew?: boolean }) {
      if (options?.onlyIfNew && records.has(key)) {
        return { modified: false, etag: 'existing' };
      }
      records.set(key, value as DriftDedupeRecord);
      return { modified: true, etag: 'new' };
    },
    async delete(key: string) {
      records.delete(key);
    },
  };
  return {
    records,
    ...createBlobDriftDedupeStore(fakeBlobStore as never),
  };
};

const makeBaseEnv = (overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  DRIFT_WEBHOOK_TOKEN: 'test-drift-secret-token-value',
  GMAIL_CLIENT_ID: 'client-id',
  GMAIL_CLIENT_SECRET: 'client-secret',
  OPERATIONAL_TELEMETRY_GMAIL_REFRESH_TOKEN: 'refresh-token',
  OPERATIONAL_TELEMETRY_ALERT_SENDER: 'maintainer@example.org',
  ELOISA_DRIFT_ALERT_RECIPIENT: 'maintainer@example.org',
  ...overrides,
});

describe('eloisa-drift-alert Netlify function', () => {
  it('validates allowed origins, bearer token, and 0-PHI payload rules', () => {
    expect(isAllowedDriftOrigin(undefined)).toBe(true);
    expect(isAllowedDriftOrigin('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')).toBe(true);
    expect(isAllowedDriftOrigin('https://evil.example.com')).toBe(false);

    expect(verifyBearerToken('Bearer secret-123', 'secret-123')).toBe(true);
    expect(verifyBearerToken('Bearer wrong-123', 'secret-123')).toBe(false);
    expect(verifyBearerToken(undefined, 'secret-123')).toBe(false);

    const valid = validateEloisaDriftPayload(makeValidPayload());
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(buildDriftFingerprint(valid.report)).toBe(
        'build-abc123|webpack_drift|worklist-medical|/dashboard/encounter-list'
      );
    }

    const withRun = validateEloisaDriftPayload(
      makeValidPayload({ skeleton: '<main data-x="12.345.678-9"></main>' })
    );
    expect(withRun).toEqual({ ok: false, error: 'potential_phi_detected' });

    const withEmail = validateEloisaDriftPayload(
      makeValidPayload({ skeleton: '<main data-x="user@hospital.cl"></main>' })
    );
    expect(withEmail).toEqual({ ok: false, error: 'potential_phi_detected' });

    const withDigits = validateEloisaDriftPayload(
      makeValidPayload({ skeleton: '<main data-x="1234567"></main>' })
    );
    expect(withDigits).toEqual({ ok: false, error: 'potential_phi_detected' });

    const wrongSchema = validateEloisaDriftPayload(makeValidPayload({ phiFree: false }));
    expect(wrongSchema).toEqual({ ok: false, error: 'invalid_schema' });
  });

  it('isolates production and preview Blobs stores and resolves self-send mailbox', () => {
    expect(
      driftDedupeStoreName({
        deploy: { context: 'production', id: 'dep-1', published: true },
        site: { url: 'https://hhr-hospitalizados.app' },
      })
    ).toBe('eloisa-drift-alerts-v1-production');

    expect(
      driftDedupeStoreName({
        deploy: { context: 'deploy-preview', id: 'dep-42', published: false },
        site: { url: 'https://deploy-preview-42--testinghhr.netlify.app' },
      })
    ).toBe('eloisa-drift-alerts-v1-preview-dep-42');

    const mailbox = resolveDriftMailbox(makeBaseEnv({ ELOISA_DRIFT_ALERT_RECIPIENT: undefined }));
    expect(mailbox).toEqual({
      sender: { name: 'Alertas Eloísa HHR', email: 'maintainer@example.org' },
      recipients: ['maintainer@example.org'],
      refreshToken: 'refresh-token',
    });

    expect(resolveDriftMailbox(makeBaseEnv({ GMAIL_CLIENT_SECRET: undefined }))).toBeNull();
  });

  it('handles OPTIONS preflight, method checks, auth, and PHI rejections cleanly', async () => {
    const dedupe = makeMemoryDedupeStore();
    const handler = createEloisaDriftAlertHandler({
      env: () => makeBaseEnv(),
      dedupeStore: () => dedupe,
      fetchMap: vi.fn().mockResolvedValue(''),
      analyzeDrift: vi.fn(),
      sendMail: vi.fn(),
      now: () => Date.parse('2026-12-05T18:00:00.000Z'),
      log: vi.fn(),
    });

    const evilOrigin = await handler({
      httpMethod: 'POST',
      headers: { origin: 'https://untrusted.example' },
      body: '{}',
    });
    expect(evilOrigin.statusCode).toBe(403);

    const preflight = await handler({
      httpMethod: 'OPTIONS',
      headers: { origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    });
    expect(preflight.statusCode).toBe(200);
    expect(preflight.headers['Access-Control-Allow-Origin']).toBe(
      'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    );

    const getMethod = await handler({
      httpMethod: 'GET',
      headers: {},
    });
    expect(getMethod.statusCode).toBe(405);

    const unauth = await handler({
      httpMethod: 'POST',
      headers: { authorization: 'Bearer wrong' },
      body: JSON.stringify(makeValidPayload()),
    });
    expect(unauth.statusCode).toBe(401);

    const badJson = await handler({
      httpMethod: 'POST',
      headers: { authorization: 'Bearer test-drift-secret-token-value' },
      body: '{not-json',
    });
    expect(badJson.statusCode).toBe(400);

    const phiBody = await handler({
      httpMethod: 'POST',
      headers: { authorization: 'Bearer test-drift-secret-token-value' },
      body: JSON.stringify(makeValidPayload({ skeleton: '<div>15.222.333-K</div>' })),
    });
    expect(phiBody.statusCode).toBe(422);
    expect(JSON.parse(phiBody.body)).toEqual({ ok: false, error: 'potential_phi_detected' });
  });

  it('analyzes drift, sends self-addressed email once, and deduplicates repeat reports', async () => {
    const dedupe = makeMemoryDedupeStore();
    const fetchMap = vi.fn().mockResolvedValue('const ELOISA_MAP = { tabs: {} };');
    const analyzeDrift = vi.fn().mockResolvedValue({
      text: '1. Diagnóstico probable: cambió clase MuiTable.',
      providerLabel: 'gemini/gemini-3-flash-preview',
    });
    const sendMail = vi.fn().mockResolvedValue({ gmailId: 'msg-001' });
    const log = vi.fn();

    const handler = createEloisaDriftAlertHandler({
      env: () => makeBaseEnv(),
      dedupeStore: () => dedupe,
      fetchMap,
      analyzeDrift,
      sendMail,
      now: () => Date.parse('2026-12-05T18:00:00.000Z'),
      log,
    });

    const first = await handler({
      httpMethod: 'POST',
      headers: {
        origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        authorization: 'Bearer test-drift-secret-token-value',
        'x-nf-client-connection-ip': '203.0.113.10',
      },
      body: JSON.stringify(makeValidPayload()),
    });

    expect(first.statusCode).toBe(200);
    expect(JSON.parse(first.body)).toEqual({
      ok: true,
      status: 'analyzed_and_notified',
      fingerprint: 'build-abc123|webpack_drift|worklist-medical|/dashboard/encounter-list',
    });
    expect(fetchMap).toHaveBeenCalledTimes(1);
    expect(analyzeDrift).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0]?.[0].mailbox.sender.email).toBe('maintainer@example.org');
    expect(sendMail.mock.calls[0]?.[0].mailbox.recipients).toEqual(['maintainer@example.org']);

    const second = await handler({
      httpMethod: 'POST',
      headers: {
        origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        authorization: 'Bearer test-drift-secret-token-value',
        'x-nf-client-connection-ip': '203.0.113.10',
      },
      body: JSON.stringify(makeValidPayload()),
    });

    expect(second.statusCode).toBe(200);
    expect(JSON.parse(second.body)).toEqual({
      ok: true,
      status: 'already_notified',
      fingerprint: 'build-abc123|webpack_drift|worklist-medical|/dashboard/encounter-list',
    });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it('releases the dedupe claim if Gmail delivery fails so a retry can succeed', async () => {
    const dedupe = makeMemoryDedupeStore();
    const sendMail = vi
      .fn()
      .mockRejectedValueOnce(new Error('gmail_temp_error'))
      .mockResolvedValueOnce({ gmailId: 'msg-retry-ok' });

    const handler = createEloisaDriftAlertHandler({
      env: () => makeBaseEnv(),
      dedupeStore: () => dedupe,
      fetchMap: vi.fn().mockResolvedValue(''),
      analyzeDrift: vi.fn().mockResolvedValue({ text: 'ok', providerLabel: 'gemini/test' }),
      sendMail,
      now: () => Date.parse('2026-12-05T18:00:00.000Z'),
      log: vi.fn(),
    });

    const failed = await handler({
      httpMethod: 'POST',
      headers: {
        authorization: 'Bearer test-drift-secret-token-value',
        'x-nf-client-connection-ip': '203.0.113.11',
      },
      body: JSON.stringify(makeValidPayload({ eloisaBuildId: 'build-retry' })),
    });
    expect(failed.statusCode).toBe(502);

    const retried = await handler({
      httpMethod: 'POST',
      headers: {
        authorization: 'Bearer test-drift-secret-token-value',
        'x-nf-client-connection-ip': '203.0.113.11',
      },
      body: JSON.stringify(makeValidPayload({ eloisaBuildId: 'build-retry' })),
    });
    expect(retried.statusCode).toBe(200);
    expect(JSON.parse(retried.body).status).toBe('analyzed_and_notified');
  });

  it('falls back cleanly when AI provider throws and formats a zero-execution alert email', async () => {
    const validated = validateEloisaDriftPayload(makeValidPayload());
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const analysis = await analyzeDriftWithAI(validated.report, '// map', {
      env: { GEMINI_API_KEY: 'fake-key' },
      resolveConfig: () => ({
        provider: 'gemini',
        apiKey: 'fake-key',
        model: 'gemini-3-flash-preview',
      }),
      generateText: vi.fn().mockRejectedValue(new Error('upstream_500')),
    });

    expect(analysis.providerLabel).toBe('gemini/gemini-3-flash-preview (fallback)');
    expect(analysis.text).toContain('Análisis IA no disponible temporalmente');

    const mail = formatDriftAlertEmail(
      validated.report,
      buildDriftFingerprint(validated.report),
      analysis.text,
      analysis.providerLabel
    );
    expect(mail.subject).toContain('webpack_drift');
    expect(mail.body).toContain('nunca evalúa ni ejecuta respuestas remotas');
  });
});
