import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  dispatchOperationalTelemetryExternally,
  resolveOperationalTelemetryExternalConfig,
  setOperationalTelemetryAuthTokenProvider,
} from '@/services/observability/operationalTelemetryExternalAdapter';
import type { OperationalTelemetryOperation } from '@/shared/observability/operationalTelemetryOperations';

const event = {
  category: 'sync' as const,
  status: 'failed' as const,
  operation: 'refresh_daily_record' as const,
  timestamp: '2026-03-07T10:00:00.000Z',
};

describe('operationalTelemetryExternalAdapter', () => {
  beforeEach(() => {
    setOperationalTelemetryAuthTokenProvider(null);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    setOperationalTelemetryAuthTokenProvider(null);
  });

  it('resolves disabled config without endpoint', () => {
    expect(resolveOperationalTelemetryExternalConfig()).toEqual({
      enabled: false,
      endpoint: undefined,
      sampleRate: 1,
    });
  });

  it('sends payload through beacon when configured', async () => {
    vi.stubEnv('VITE_OPERATIONAL_TELEMETRY_ENDPOINT', 'https://example.test/ops');
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(globalThis, 'navigator', {
      value: { sendBeacon },
      configurable: true,
    });

    const sent = await dispatchOperationalTelemetryExternally(event);

    expect(sent).toBe(true);
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(sendBeacon).toHaveBeenCalledWith('https://example.test/ops', expect.any(Blob));
  });

  it('falls back to fetch when beacon is unavailable', async () => {
    vi.stubEnv('VITE_OPERATIONAL_TELEMETRY_ENDPOINT', 'https://example.test/ops');
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchSpy);
    Object.defineProperty(globalThis, 'navigator', {
      value: {},
      configurable: true,
    });

    const sent = await dispatchOperationalTelemetryExternally(event);

    expect(sent).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://example.test/ops',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
      })
    );
  });
  it('does not claim success when the durable receiver rejects the request', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    expect(
      await dispatchOperationalTelemetryExternally(event, {
        enabled: true,
        endpoint: '/telemetry',
        sampleRate: 1,
      })
    ).toBe(false);
  });
  it('sanitizes sensitive free text before it reaches fetch, including unknown operation names', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchSpy);
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
    await dispatchOperationalTelemetryExternally(
      {
        ...event,
        // The type forbids it; the sanitizer still guards untyped input such as old stored events.
        operation: 'Juan Perez' as OperationalTelemetryOperation,
        issues: ['Juan Perez 12.345.678-9'],
        context: { runId: 'Juan Perez', patientCount: 3 },
      },
      { enabled: true, endpoint: '/telemetry', sampleRate: 1 }
    );
    const body = fetchSpy.mock.calls[0][1].body;
    expect(body).not.toContain('Juan');
    expect(body).not.toContain('12.345.678');
    expect(JSON.parse(body).event).toMatchObject({
      operation: 'other_operation',
      context: { patientCount: 3 },
    });
  });

  it('uses fetch with Bearer Authorization for failed events when a signed-in user token provider is registered', async () => {
    setOperationalTelemetryAuthTokenProvider(vi.fn().mockResolvedValue('firebase-id-token-123'));
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(globalThis, 'navigator', {
      value: { sendBeacon },
      configurable: true,
    });
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchSpy);

    const sent = await dispatchOperationalTelemetryExternally(event, {
      enabled: true,
      endpoint: '/.netlify/functions/operational-telemetry',
      sampleRate: 1,
    });

    expect(sent).toBe(true);
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledWith(
      '/.netlify/functions/operational-telemetry',
      expect.objectContaining({
        method: 'POST',
        keepalive: true,
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Authorization: 'Bearer firebase-id-token-123',
        }),
      })
    );
  });
});
