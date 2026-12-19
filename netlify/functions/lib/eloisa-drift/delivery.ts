import { getStore, type Store } from '@netlify/blobs';
import { getClinicalCalendarDateISO } from '../../../../src/utils/clinicalTimeZone';
import { sendOperationalEmail } from '../gmailClient';
import { createAlertBlobFetch, type TelemetryRuntimeContext } from '../telemetry-alerts/store';
import { hashDriftFingerprint, type SanitizedEloisaDriftReport } from './schema';

const EMAIL_RE = /^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/;
const DEFAULT_ELOISA_MAP_RAW_URL =
  'https://raw.githubusercontent.com/DanielOpazoD/extensioneloisahhr/main/extension/contratos/eloisa-map.js';
const MAP_FETCH_TIMEOUT_MS = 5_000;
const MAP_MAX_CHARS = 12_000;
const MAP_MAX_BYTES = 32_768;
const MAIL_SEND_TIMEOUT_MS = 10_000;
const CLAIM_STALE_MS = 120_000;

export interface DriftMailboxConfig {
  sender: { name: string; email: string };
  recipients: string[];
  refreshToken?: string;
}

export interface DriftDedupeRecord {
  status: 'in_progress' | 'sent';
  fingerprint: string;
  updatedAt: string;
  gmailId?: string;
}

export interface DriftDedupeStore {
  claim(fingerprint: string, nowMs: number): Promise<'claimed' | 'already_notified'>;
  markSent(fingerprint: string, nowMs: number, gmailId?: string): Promise<void>;
  release(fingerprint: string): Promise<void>;
}

export const driftDedupeStoreName = (context: TelemetryRuntimeContext): string => {
  if (!context?.deploy?.id || !/^[a-zA-Z0-9-]{1,80}$/.test(context.deploy.id)) {
    throw new Error('drift_deploy_context_missing');
  }
  return context.deploy.context === 'production' && context.deploy.published
    ? 'eloisa-drift-alerts-v1-production'
    : `eloisa-drift-alerts-v1-preview-${context.deploy.id}`;
};

export const createBlobDriftDedupeStore = (
  store: Pick<Store, 'get' | 'setJSON' | 'delete'>
): DriftDedupeStore => {
  const keyOf = (fingerprint: string) => `fp-${hashDriftFingerprint(fingerprint).slice(0, 32)}`;

  return {
    async claim(fingerprint, nowMs) {
      const key = keyOf(fingerprint);
      const existing = (await store.get(key, { type: 'json' })) as DriftDedupeRecord | null;
      if (existing?.status === 'sent') {
        return 'already_notified';
      }
      if (existing?.status === 'in_progress') {
        const ageMs = nowMs - Date.parse(existing.updatedAt || '');
        if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < CLAIM_STALE_MS) {
          return 'already_notified';
        }
        await store.delete(key);
      }
      const record: DriftDedupeRecord = {
        status: 'in_progress',
        fingerprint,
        updatedAt: new Date(nowMs).toISOString(),
      };
      const result = await store.setJSON(key, record, { onlyIfNew: true });
      return result.modified ? 'claimed' : 'already_notified';
    },
    async markSent(fingerprint, nowMs, gmailId) {
      const key = keyOf(fingerprint);
      const record: DriftDedupeRecord = {
        status: 'sent',
        fingerprint,
        updatedAt: new Date(nowMs).toISOString(),
        ...(gmailId ? { gmailId } : {}),
      };
      await store.setJSON(key, record);
    },
    async release(fingerprint) {
      await store.delete(keyOf(fingerprint));
    },
  };
};

export const getRuntimeDriftDedupeStore = (
  context: TelemetryRuntimeContext,
  deadlineAt = Date.now() + 24_000
): DriftDedupeStore =>
  createBlobDriftDedupeStore(
    getStore({
      name: driftDedupeStoreName(context),
      consistency: 'strong',
      fetch: createAlertBlobFetch(fetch, deadlineAt),
    })
  );

export const resolveDriftMailbox = (env: NodeJS.ProcessEnv): DriftMailboxConfig | null => {
  const senderAddress = (
    env.ELOISA_DRIFT_ALERT_SENDER ||
    env.OPERATIONAL_TELEMETRY_ALERT_SENDER ||
    ''
  ).trim();
  const refreshToken = (
    env.ELOISA_DRIFT_GMAIL_REFRESH_TOKEN ||
    env.OPERATIONAL_TELEMETRY_GMAIL_REFRESH_TOKEN ||
    ''
  ).trim();
  const rawRecipients = (env.ELOISA_DRIFT_ALERT_RECIPIENT || senderAddress).trim();
  const recipients = rawRecipients.split(/[,;\s]+/).filter(Boolean);

  if (!senderAddress || !EMAIL_RE.test(senderAddress)) return null;
  if (
    !recipients.length ||
    recipients.length > 5 ||
    recipients.some(addr => !EMAIL_RE.test(addr))
  ) {
    return null;
  }
  if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET || !refreshToken) {
    return null;
  }

  return {
    sender: {
      name: env.ELOISA_DRIFT_ALERT_SENDER_NAME?.trim() || 'Alertas Eloísa HHR',
      email: senderAddress,
    },
    recipients,
    refreshToken,
  };
};

export const fetchEloisaMapSnippet = async (
  env: NodeJS.ProcessEnv,
  fetcher: typeof fetch = fetch
): Promise<string> => {
  const rawUrl = (env.ELOISA_MAP_RAW_URL || DEFAULT_ELOISA_MAP_RAW_URL).trim();
  if (!rawUrl.startsWith('https://')) {
    return '(eloisa-map.js no configurado con HTTPS)';
  }
  try {
    const response = await fetcher(rawUrl, {
      redirect: 'error',
      signal: AbortSignal.timeout(MAP_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      return `(No se pudo descargar eloisa-map.js: HTTP ${response.status})`;
    }
    const reader = response.body?.getReader();
    if (!reader) {
      const text = await response.text();
      return text.slice(0, MAP_MAX_CHARS);
    }
    const chunks: Uint8Array[] = [];
    let receivedBytes = 0;
    while (receivedBytes < MAP_MAX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = MAP_MAX_BYTES - receivedBytes;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      receivedBytes += slice.byteLength;
      if (receivedBytes >= MAP_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    return Buffer.concat(chunks).toString('utf8').slice(0, MAP_MAX_CHARS);
  } catch {
    return '(No se pudo descargar eloisa-map.js por timeout o red)';
  }
};

export const buildDeterministicDriftSummary = (
  report: SanitizedEloisaDriftReport,
  eloisaMapSnippet: string
): string => {
  const signalLines = Object.entries(report.domSignals)
    .map(([key, value]) => `- ${key}: ${JSON.stringify(value)}`)
    .join('\n');
  const mapPreview = eloisaMapSnippet.trim()
    ? eloisaMapSnippet.trim().slice(0, 4_000)
    : '(sin extracto de eloisa-map.js)';
  return [
    `1. Evento detectado: \`${report.failureCode}\` sobre \`${report.target}\` en \`${report.routePattern}\` (build Eloísa \`${report.eloisaBuildId}\`, extensión \`${report.extensionVersion}\`).`,
    '2. Archivos probables a revisar en extensioneloisahhr: `extension/contratos/eloisa-map.js` y extractor asociado al target reportado.',
    '3. Señales DOM capturadas:',
    signalLines || '- (sin señales)',
    '',
    '4. Referencia actual de `extension/contratos/eloisa-map.js` (extracto acotado):',
    mapPreview,
  ].join('\n');
};

export const formatDriftAlertEmail = (
  report: SanitizedEloisaDriftReport,
  fingerprint: string,
  analysisText: string,
  providerLabel: string
): { subject: string; body: string } => {
  const subject = `[HHR Extensión] Deriva Eloísa: ${report.failureCode} (${report.target}) · build ${report.eloisaBuildId}`;
  const body = [
    'Alerta automática de deriva estructural en Eloísa (0-PHI, sin ejecución remota).',
    '',
    `Fingerprint: ${fingerprint}`,
    `Build Eloísa: ${report.eloisaBuildId}`,
    `Versión extensión: ${report.extensionVersion}`,
    `Fallo: ${report.failureCode} | Target: ${report.target} | Ruta: ${report.routePattern}`,
    `Viewport: ${report.viewport} | Capturado: ${report.capturedAt}`,
    `Proveedor análisis: ${providerLabel}`,
    '',
    '=== SEÑALES DOM ===',
    JSON.stringify(report.domSignals, null, 2),
    '',
    '=== DIAGNÓSTICO Y PROPUESTA DE CORRECCIÓN (SOLO REVISIÓN HUMANA / PR) ===',
    analysisText,
    '',
    '=== ESQUELETO DOM SANITIZADO (0-PHI) ===',
    report.skeleton || '(sin esqueleto DOM)',
    '',
    'Nota de seguridad: la extensión nunca evalúa ni ejecuta respuestas remotas.',
    'Cualquier cambio debe aplicarse mediante PR revisado y CI verde en extensioneloisahhr.',
  ].join('\n');
  return { subject, body };
};

export const sendDriftAlertEmail = async (
  params: {
    mailbox: DriftMailboxConfig;
    report: SanitizedEloisaDriftReport;
    fingerprint: string;
    subject: string;
    body: string;
  },
  sendEmail: typeof sendOperationalEmail = sendOperationalEmail,
  timeoutMs: number = MAIL_SEND_TIMEOUT_MS
): Promise<{ gmailId?: string }> => {
  const digest = hashDriftFingerprint(params.fingerprint).slice(0, 16);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      sendEmail({
        date: getClinicalCalendarDateISO(new Date(params.report.capturedAt)),
        sender: params.mailbox.sender,
        recipients: params.mailbox.recipients,
        refreshToken: params.mailbox.refreshToken,
        subject: params.subject,
        body: params.body,
        deliveryOptions: {
          timeoutMs,
          messageId: `<hhr-alert-eloisa-${digest}@hospitalhangaroa.cl>`,
        },
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('mail_delivery_timeout')), timeoutMs);
      }),
    ]);
    return { gmailId: typeof result?.id === 'string' ? result.id : undefined };
  } finally {
    if (timer) clearTimeout(timer);
  }
};
