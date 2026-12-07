import { getStore, type Store } from '@netlify/blobs';
import { getClinicalCalendarDateISO } from '../../../../src/utils/clinicalTimeZone';
import {
  generateClinicalAIText,
  resolveClinicalAIProviderConfig,
  type ClinicalAIProviderConfig,
} from '../ai-provider';
import { sendOperationalEmail } from '../gmailClient';
import { createAlertBlobFetch, type TelemetryRuntimeContext } from '../telemetry-alerts/store';
import { hashDriftFingerprint, type SanitizedEloisaDriftReport } from './schema';

const EMAIL_RE = /^[^\s<>@,;\r\n]+@[^\s<>@,;\r\n]+\.[^\s<>@,;\r\n]+$/;
const DEFAULT_ELOISA_MAP_RAW_URL =
  'https://raw.githubusercontent.com/DanielOpazoD/extensioneloisahhr/main/extension/contratos/eloisa-map.js';
const MAP_FETCH_TIMEOUT_MS = 5_000;
const MAP_MAX_CHARS = 12_000;
const AI_ANALYSIS_TIMEOUT_MS = 14_000;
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
      signal: AbortSignal.timeout(MAP_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      return `(No se pudo descargar eloisa-map.js: HTTP ${response.status})`;
    }
    const text = await response.text();
    return text.slice(0, MAP_MAX_CHARS);
  } catch {
    return '(No se pudo descargar eloisa-map.js por timeout o red)';
  }
};

const DRIFT_SYSTEM_PROMPT = [
  'Eres ingeniero mantenedor de la extensión Chrome "Rayen -> HHR · Puente de censo".',
  'Recibes un reporte 100% libre de PHI sobre deriva estructural en la SPA Eloísa (Rayen Salud).',
  'NO generes código para ejecutar en vivo en navegadores.',
  'Responde en español claro y conciso con exactamente cuatro secciones:',
  '1. Diagnóstico probable (qué cambió en Eloísa y qué contrato/selector falló).',
  '2. Archivos probables a actualizar en extensioneloisahhr (rutas exactas).',
  '3. Propuesta de parche (diff conceptual o snippet revisable para PR humano).',
  '4. Verificación recomendada antes de fusionar el PR.',
].join('\n');

export const analyzeDriftWithAI = async (
  report: SanitizedEloisaDriftReport,
  eloisaMapSnippet: string,
  deps: {
    env: NodeJS.ProcessEnv;
    resolveConfig?: (env: NodeJS.ProcessEnv) => ClinicalAIProviderConfig | null;
    generateText?: typeof generateClinicalAIText;
    timeoutMs?: number;
  }
): Promise<{ text: string; providerLabel: string }> => {
  const config = (deps.resolveConfig ?? resolveClinicalAIProviderConfig)(deps.env);
  if (!config) {
    return {
      text: 'Análisis IA no disponible: sin proveedor de IA configurado en el entorno.',
      providerLabel: 'none',
    };
  }

  const userPrompt = [
    'Reporte de deriva estructural (0-PHI):',
    JSON.stringify(report, null, 2),
    '',
    'Extracto actual de extension/contratos/eloisa-map.js:',
    eloisaMapSnippet,
  ].join('\n');

  const timeoutMs = deps.timeoutMs ?? AI_ANALYSIS_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const generated = await Promise.race([
      (deps.generateText ?? generateClinicalAIText)({
        config,
        systemPrompt: DRIFT_SYSTEM_PROMPT,
        userPrompt,
        temperature: 0.1,
        maxTokens: 1600,
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('ai_analysis_timeout')), timeoutMs);
      }),
    ]);
    const trimmed = generated.trim();
    return {
      text: trimmed || 'El proveedor IA devolvió una respuesta vacía.',
      providerLabel: `${config.provider}/${config.model}`,
    };
  } catch {
    return {
      text: `Análisis IA no disponible temporalmente (${config.provider}/${config.model}). Revisa el esqueleto estructural adjunto para diagnosticar manualmente.`,
      providerLabel: `${config.provider}/${config.model} (fallback)`,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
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
