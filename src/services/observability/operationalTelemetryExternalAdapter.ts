import type {
  OperationalTelemetryEvent,
  OperationalTelemetryStatus,
} from '@/shared/observability/operationalTelemetryTypes';
import { fetchWithTimeout } from '@/utils/fetchWithTimeout';

const EXTERNAL_TELEMETRY_FETCH_TIMEOUT_MS = 8_000;

export interface OperationalTelemetryExternalConfig {
  enabled: boolean;
  endpoint?: string;
  sampleRate: number;
}

const DEFAULT_SAMPLE_RATE = 1;

const normalizeSampleRate = (raw: string | undefined): number => {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_SAMPLE_RATE;
  return Math.max(0, Math.min(1, parsed));
};

export const resolveOperationalTelemetryExternalConfig = (): OperationalTelemetryExternalConfig => {
  const endpoint = import.meta.env.VITE_OPERATIONAL_TELEMETRY_ENDPOINT?.trim();
  const sampleRate = normalizeSampleRate(import.meta.env.VITE_OPERATIONAL_TELEMETRY_SAMPLE_RATE);

  return {
    enabled: Boolean(endpoint),
    endpoint: endpoint || undefined,
    sampleRate,
  };
};

const shouldSampleStatus = (status: OperationalTelemetryStatus, sampleRate: number): boolean => {
  if (status === 'failed') return true;
  if (sampleRate >= 1) return true;
  return Math.random() <= sampleRate;
};

/**
 * The recorded event still holds raw `Error.message` text and arbitrary context for the local
 * Observability panel. Nothing of that may reach the network, so the shared sanitizer runs here,
 * before the beacon is built, and the server runs it again on whatever arrives.
 */
const buildPayload = async (event: OperationalTelemetryEvent): Promise<string> => {
  const { sanitizeOperationalTelemetryEvent } =
    await import('../../shared/observability/operationalTelemetryPrivacy');
  return JSON.stringify({
    source: 'hhr_operational_telemetry',
    event: sanitizeOperationalTelemetryEvent(event),
  });
};

const sendWithBeacon = (endpoint: string, payload: string): boolean => {
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
    return false;
  }

  try {
    return navigator.sendBeacon(endpoint, new Blob([payload], { type: 'application/json' }));
  } catch {
    return false;
  }
};

let alertAuthTokenProvider: (() => Promise<string | null>) | null = null;

/**
 * Registers the active session's ID-token resolver from the auth layer so alertable failures can
 * authenticate against the telemetry receiver without pulling Firebase runtime modules into shared
 * UI components.
 */
export const setOperationalTelemetryAuthTokenProvider = (
  provider: (() => Promise<string | null>) | null
): void => {
  alertAuthTokenProvider = provider;
};

const resolveOptionalBearerToken = async (): Promise<string | null> => {
  if (!alertAuthTokenProvider) return null;
  try {
    const token = await alertAuthTokenProvider();
    return typeof token === 'string' && token.trim() ? token : null;
  } catch {
    return null;
  }
};

const sendWithFetch = async (
  endpoint: string,
  payload: string,
  extraHeaders: Record<string, string> = {}
): Promise<void> => {
  if (typeof fetch !== 'function') throw new Error('telemetry_transport_unavailable');

  const response = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: payload,
    keepalive: true,
    timeoutMs: EXTERNAL_TELEMETRY_FETCH_TIMEOUT_MS,
  });
  if (!response.ok) throw new Error('telemetry_not_accepted');
};

export const dispatchOperationalTelemetryExternally = async (
  event: OperationalTelemetryEvent,
  config: OperationalTelemetryExternalConfig = resolveOperationalTelemetryExternalConfig()
): Promise<boolean> => {
  if (!config.enabled || !config.endpoint) {
    return false;
  }
  if (!shouldSampleStatus(event.status, config.sampleRate)) {
    return false;
  }

  try {
    const payload = await buildPayload(event);
    if (event.status === 'failed' && typeof fetch === 'function') {
      const bearerToken = await resolveOptionalBearerToken();
      if (bearerToken) {
        await sendWithFetch(config.endpoint, payload, {
          Authorization: `Bearer ${bearerToken}`,
        });
        return true;
      }
    }
    if (sendWithBeacon(config.endpoint, payload)) return true;
    await sendWithFetch(config.endpoint, payload);
    return true;
  } catch {
    return false;
  }
};
