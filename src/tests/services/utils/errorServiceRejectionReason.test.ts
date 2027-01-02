// @vitest-environment jsdom
import * as operationalTelemetryExternalAdapterModule from '@/services/observability/operationalTelemetryExternalAdapter';
import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { sanitizeOperationalTelemetryEvent } from '@/shared/observability/operationalTelemetryPrivacy';
import { errorService } from '@/services/utils/errorService';

const mocks = vi.hoisted(() => ({ external: vi.fn() }));

let telemetryExternalSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  telemetryExternalSpy = vi
    .spyOn(operationalTelemetryExternalAdapterModule, 'dispatchOperationalTelemetryExternally')
    .mockImplementation(
      mocks.external as typeof operationalTelemetryExternalAdapterModule.dispatchOperationalTelemetryExternally
    );
});
afterEach(() => {
  telemetryExternalSpy?.mockRestore();
});

const reject = (reason: unknown) =>
  window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason }));

const dispatchedReason = async () => {
  await vi.waitFor(() => expect(mocks.external).toHaveBeenCalled());
  const event = mocks.external.mock.calls[0][0] as { context?: Record<string, unknown> };
  return JSON.parse(JSON.stringify(event.context?.reason)) as unknown;
};

describe('the cause of an uncaught rejection', () => {
  beforeEach(() => {
    expect(errorService).toBeDefined();
    mocks.external.mockClear();
  });

  it('keeps the name and message of an Error in structured diagnostic context', async () => {
    class SyntheticGateError extends Error {
      override name = 'SyntheticGateError';
    }
    reject(new SyntheticGateError('Estamos verificando los últimos datos.'));

    expect(await dispatchedReason()).toEqual({
      name: 'SyntheticGateError',
      message: 'Estamos verificando los últimos datos.',
    });
  });

  it('keeps diagnostic fields of an object reason without uncloneable or secret keys', async () => {
    reject({
      name: 'SyntheticError',
      message: 'Synthetic object',
      code: 'synthetic_code',
      callback: () => undefined,
      password: 'synthetic-secret',
    });

    expect(await dispatchedReason()).toEqual({
      name: 'SyntheticError',
      message: 'Synthetic object',
      code: 'synthetic_code',
    });
  });

  it('does not send the cause outside this browser', async () => {
    reject(
      Object.assign(new Error('Detalle sintético'), {
        code: 'synthetic_code',
        password: 'synthetic-secret',
        callback: () => undefined,
      })
    );

    await vi.waitFor(() => expect(mocks.external).toHaveBeenCalled());
    // The adapter sends only what the privacy gate returns.
    const sent = sanitizeOperationalTelemetryEvent(mocks.external.mock.calls[0][0]);
    expect(sent.context).not.toHaveProperty('reason');
    expect(JSON.stringify(sent)).not.toContain('Detalle sintético');
    expect(JSON.stringify(sent)).not.toContain('synthetic-secret');
    expect(JSON.stringify(sent)).not.toContain('synthetic_code');
  });
});
