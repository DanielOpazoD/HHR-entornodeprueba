/**
 * Lightweight capability handshake between HHR and the Eloísa browser extension.
 *
 * The check never reads clinical payloads or authentication tokens. It only confirms that the
 * extension version/protocol is compatible and that the relay content scripts answer in the
 * currently open Ficha Médico and Gestión de Camas tabs.
 */

import { parseStrictIsoInstant } from '../mapping/localTimestamp';
import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';

export const RAYEN_EXTENSION_HEALTH_REQUEST_TYPE = 'HHR_RAYEN_EXTENSION_HEALTH_REQUEST';
export const RAYEN_EXTENSION_HEALTH_RESULT_TYPE = 'HHR_RAYEN_EXTENSION_HEALTH_RESULT';
export const RAYEN_EXTENSION_HEALTH_PUSH_TYPE = 'HHR_RAYEN_EXTENSION_HEALTH_PUSH';
/** Passive checks stay short; the last fresh report and heartbeat cover recovery. */
export const RAYEN_EXTENSION_PASSIVE_HEALTH_TIMEOUT_MS = 10_000;
/** GC renewal can need 4 × 5 s: relay, rejected token, recapture, renewed-token probe. */
export const RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS = 25_000;
export const RAYEN_EXTENSION_PROTOCOL_VERSION = 5;
export const isRayenExtensionVersion = (version: string) => /^\d+(?:\.\d+){0,3}$/.test(version);
export type RayenSourceAvailability = 'ready' | 'missing' | 'stale';

export interface RayenSourceHealth {
  status: RayenSourceAvailability;
  message: string;
  reason?:
    | 'connected'
    | 'outdated_tab'
    | 'relay_disconnected'
    | 'session_expired'
    | 'session_unverified'
    | 'tab_missing';
  bridgeVersion?: string;
  bridgeGeneration?: string;
  /** Segundos de vigencia restantes de la sesión de la fuente, al momento del reporte. */
  remainingSeconds?: number | null;
  /** Vencimiento absoluto (epoch ms): permite recalcular la vigencia con el reloj local. */
  expiresAt?: number | null;
  /** La extensión marca la sesión como próxima a vencer (ventana de 10 min). */
  expiring?: boolean;
  /** Último probe autenticado exitoso (epoch ms; solo Gestión de Camas). */
  lastVerifiedAt?: number | null;
  /** Origen de la conexión temporal de Gestión de Camas. */
  connectionSource?: 'session' | 'tab' | 'none';
  /** Estado visible de la SPA de Gestión de Camas, independiente del token API temporal. */
  pageState?: 'authenticated' | 'login' | 'unknown';
  /** Ruta visible sin datos sensibles, útil para explicar estados híbridos. */
  pageRoute?: string;
  /** Identidad de la sesión de la fuente, cuando la extensión la conoce. */
  identity?: { fullName?: string; username?: string; role?: string };
}

export interface RayenExtensionHealthReport {
  version: string;
  /** Content fingerprint of the packaged runtime; absent on legacy/local source folders. */
  buildId?: string;
  runtimeGeneration?: string;
  runtimeStartedAt?: number;
  protocolVersion: number;
  /** Only the background action route sets this after bypassing passive session leases. */
  syncPreflight?: boolean;
  capabilities?: string[];
  checkedAt: string;
  fichaMedico: RayenSourceHealth;
  gestionCamas: RayenSourceHealth;
  hhr?: RayenSourceHealth;
}

export interface RayenExtensionHealthCheck {
  report: RayenExtensionHealthReport | null;
  error?: string;
}

const isSourceIdentity = (value: unknown): boolean => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const identity = value as Record<string, unknown>;
  return ['fullName', 'username', 'role'].every(
    key => identity[key] === undefined || typeof identity[key] === 'string'
  );
};

const isSourceHealth = (value: unknown): value is RayenSourceHealth => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    (candidate.status === 'ready' ||
      candidate.status === 'missing' ||
      candidate.status === 'stale') &&
    typeof candidate.message === 'string' &&
    (candidate.reason === undefined ||
      candidate.reason === 'connected' ||
      candidate.reason === 'outdated_tab' ||
      candidate.reason === 'relay_disconnected' ||
      candidate.reason === 'session_expired' ||
      candidate.reason === 'session_unverified' ||
      candidate.reason === 'tab_missing') &&
    (candidate.bridgeVersion === undefined || typeof candidate.bridgeVersion === 'string') &&
    (candidate.bridgeGeneration === undefined || typeof candidate.bridgeGeneration === 'string') &&
    (candidate.remainingSeconds === undefined ||
      candidate.remainingSeconds === null ||
      Number.isFinite(candidate.remainingSeconds)) &&
    (candidate.expiresAt === undefined ||
      candidate.expiresAt === null ||
      Number.isFinite(candidate.expiresAt)) &&
    (candidate.expiring === undefined || typeof candidate.expiring === 'boolean') &&
    (candidate.lastVerifiedAt === undefined ||
      candidate.lastVerifiedAt === null ||
      Number.isFinite(candidate.lastVerifiedAt)) &&
    (candidate.identity === undefined || isSourceIdentity(candidate.identity))
  );
};

export const isRayenExtensionHealthReport = (
  value: unknown
): value is RayenExtensionHealthReport => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.version === 'string' &&
    (candidate.buildId === undefined ||
      (typeof candidate.buildId === 'string' && /^[a-f0-9]{64}$/.test(candidate.buildId))) &&
    (candidate.runtimeGeneration === undefined ||
      typeof candidate.runtimeGeneration === 'string') &&
    (candidate.runtimeStartedAt === undefined || Number.isFinite(candidate.runtimeStartedAt)) &&
    Number.isSafeInteger(candidate.protocolVersion) &&
    (candidate.syncPreflight === undefined || typeof candidate.syncPreflight === 'boolean') &&
    (candidate.capabilities === undefined ||
      (Array.isArray(candidate.capabilities) &&
        candidate.capabilities.every(capability => typeof capability === 'string'))) &&
    typeof candidate.checkedAt === 'string' &&
    parseStrictIsoInstant(candidate.checkedAt) !== null &&
    isSourceHealth(candidate.fichaMedico) &&
    isSourceHealth(candidate.gestionCamas) &&
    (candidate.hhr === undefined || isSourceHealth(candidate.hhr))
  );
};

const unavailableHealth = (): RayenExtensionHealthCheck => ({
  report: null,
  error: 'Sin conexión con Eloísa. Puedes seguir trabajando en HHR.',
});

const readHealth = (data: Record<string, unknown>): RayenExtensionHealthCheck => {
  if (data.ok === false || data.error || data.errorCode) return unavailableHealth();
  return isRayenExtensionHealthReport(data.report)
    ? { report: data.report }
    : { report: null, error: 'No se pudo verificar la conexión con Eloísa.' };
};

/**
 * Escucha los reportes de salud que la extensión empuja sola (capability
 * `health-push`): un latido periódico con chrome.alarms y un push inmediato
 * tras cada transición de sesión de Gestión de Camas. Es la contraparte pasiva
 * de requestRayenExtensionHealth — mismo reporte, sin pregunta previa.
 */
export const subscribeToRayenExtensionHealthPush = (
  onReport: (report: RayenExtensionHealthReport) => void
): (() => void) => {
  if (typeof window === 'undefined') return () => {};
  const onMessage = (event: MessageEvent): void => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data as Record<string, unknown> | null;
    if (!data || data.type !== RAYEN_EXTENSION_HEALTH_PUSH_TYPE) return;
    const { report } = readHealth(data);
    if (report) onReport(report);
  };
  window.addEventListener('message', onMessage);
  return () => window.removeEventListener('message', onMessage);
};

export const requestRayenExtensionHealth = (
  timeoutMs = RAYEN_EXTENSION_PASSIVE_HEALTH_TIMEOUT_MS,
  options: { verifySessions?: boolean } = {}
): Promise<RayenExtensionHealthCheck> => {
  if (typeof window === 'undefined') {
    return Promise.resolve({
      report: null,
      error: 'El diagnóstico Eloísa requiere el navegador.',
    });
  }

  return requestViaBridgeChannel<RayenExtensionHealthCheck>({
    prefix: 'health',
    requestType: RAYEN_EXTENSION_HEALTH_REQUEST_TYPE,
    resultType: RAYEN_EXTENSION_HEALTH_RESULT_TYPE,
    payload: options.verifySessions ? { verifySessions: true } : {},
    timeoutMs,
    onTimeout: unavailableHealth,
    onDispatchError: unavailableHealth,
    mapResult: readHealth,
  });
};
