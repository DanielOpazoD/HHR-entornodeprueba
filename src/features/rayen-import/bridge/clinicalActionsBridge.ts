import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';
import {
  decodeClinicalAntecedentDetail,
  type ClinicalAntecedentDetail,
} from './clinicalAntecedentDetail';
export type { ClinicalAntecedentDetail } from './clinicalAntecedentDetail';

export interface ClinicalDauAuth {
  flowId: string;
  url: string;
  reason?: 'profile';
}

/** Only the packaged extension's login page may receive credentials. */
export const decodeClinicalDauAuth = (value: unknown): ClinicalDauAuth | undefined => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
  if (!('flowId' in value) || typeof value.flowId !== 'string') return;
  if (!('url' in value) || typeof value.url !== 'string') return;
  if (!/^[0-9a-f-]{36}$/.test(value.flowId)) return;
  try {
    const url = new URL(value.url);
    if (
      url.protocol !== 'chrome-extension:' ||
      !/^[a-p]{32}$/.test(url.hostname) ||
      url.pathname !== '/urgency-login.html' ||
      url.username ||
      url.password ||
      url.hash ||
      Array.from(url.searchParams.keys()).length !== 1 ||
      url.searchParams.get('flow') !== value.flowId
    )
      return;
    return {
      flowId: value.flowId,
      url: url.href,
      ...('reason' in value && value.reason === 'profile' ? { reason: 'profile' as const } : {}),
    };
  } catch {
    return;
  }
};

export type ClinicalAntecedentSource = 'Primaria' | 'Secundaria';

export interface ClinicalAntecedentEntry {
  id: string;
  source: string;
  date: string;
  diagnosis: string;
  facility: string;
  type: string;
  windowEnd?: string;
}
export interface ClinicalActionResult {
  ok: boolean;
  opened?: boolean;
  error?: string;
  source?: ClinicalAntecedentSource;
  entries?: ClinicalAntecedentEntry[];
  warnings?: string[];
  unavailableSources?: ClinicalAntecedentSource[];
  windowStart?: string;
  windowEnd?: string;
  nextBeforeDate?: string | null;
  detail?: ClinicalAntecedentDetail;
  auth?: ClinicalDauAuth;
}

const decodeEntries = (raw: unknown): ClinicalAntecedentEntry[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  return raw
    .filter(
      (row: unknown): row is ClinicalAntecedentEntry =>
        Boolean(row) &&
        typeof row === 'object' &&
        ['id', 'source', 'date', 'diagnosis', 'facility', 'type'].every(
          key => typeof (row as Record<string, unknown>)[key] === 'string'
        )
    )
    .map(row => ({
      ...row,
      windowEnd:
        typeof row.windowEnd === 'string' && /^\d{8}$/.test(row.windowEnd)
          ? row.windowEnd
          : undefined,
    }));
};

const READ_ONLY_ACTION_RETRY_OPS = new Set(['list', 'detail', 'urgency']);
const TRANSIENT_ACTION_ERROR_RE =
  /could not establish connection|receiving end does not exist|message (?:channel|port) closed|no se pudo conectar con la extensi[oó]n elo[ií]sa|failed to fetch|networkerror|load failed|\bhttp\s*(?:429|502|503|504)\b/i;

const waitActionRetry = (ms: number, signal?: AbortSignal): Promise<boolean> => {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise(resolve => {
    const finish = (completed: boolean) => {
      signal?.removeEventListener('abort', onAbort);
      resolve(completed);
    };
    const onAbort = () => {
      clearTimeout(timer);
      finish(false);
    };
    const timer = setTimeout(() => finish(true), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
};

const requestClinicalActionOnce = (
  encId: string,
  operation: 'prescription' | 'list' | 'detail' | 'attachment' | 'urgency' | 'dau',
  entryId?: string,
  signal?: AbortSignal,
  beforeDate?: string,
  source?: ClinicalAntecedentSource
): Promise<{ result: ClinicalActionResult; fromBridgeReply: boolean }> =>
  requestViaBridgeChannel<{ result: ClinicalActionResult; fromBridgeReply: boolean }>({
    prefix: 'clinical-action',
    requestType: 'HHR_RAYEN_CLINICAL_ACTION_REQUEST',
    resultType: 'HHR_RAYEN_CLINICAL_ACTION_RESULT',
    payload: { encId, operation, entryId, beforeDate, ...(source ? { source } : {}) },
    timeoutMs: 90_000,
    signal,
    onAbort: () => ({
      result: { ok: false, error: 'Consulta cancelada.' },
      fromBridgeReply: false,
    }),
    onTimeout: () => ({
      result: {
        ok: false,
        error: 'La extensión no respondió a la consulta clínica. Revisa tu conexión con Eloísa.',
      },
      fromBridgeReply: false,
    }),
    onDispatchError: () => ({
      result: { ok: false, error: 'No se pudo consultar la extensión Eloísa.' },
      fromBridgeReply: false,
    }),
    mapResult: data => {
      const detail = decodeClinicalAntecedentDetail(data.detail);
      const invalidDetail = data.detail !== undefined && !detail;
      return {
        fromBridgeReply: true,
        result: {
          ok: data.ok === true && !invalidDetail,
          opened: data.opened === true,
          error:
            typeof data.error === 'string'
              ? data.error
              : invalidDetail
                ? 'El detalle clínico tiene un formato inválido. Actualiza la extensión y reintenta.'
                : undefined,
          entries: decodeEntries(data.entries),
          source:
            data.source === 'Primaria' || data.source === 'Secundaria' ? data.source : undefined,
          detail,
          auth: operation === 'dau' ? decodeClinicalDauAuth(data.auth) : undefined,
          warnings: Array.isArray(data.warnings)
            ? data.warnings.filter((value: unknown): value is string => typeof value === 'string')
            : undefined,
          unavailableSources: Array.isArray(data.unavailableSources)
            ? data.unavailableSources.filter(
                (value: unknown): value is 'Primaria' | 'Secundaria' =>
                  value === 'Primaria' || value === 'Secundaria'
              )
            : undefined,
          windowStart:
            typeof data.windowStart === 'string' && /^\d{8}$/.test(data.windowStart)
              ? data.windowStart
              : undefined,
          windowEnd:
            typeof data.windowEnd === 'string' && /^\d{8}$/.test(data.windowEnd)
              ? data.windowEnd
              : undefined,
          nextBeforeDate:
            data.nextBeforeDate === null ||
            (typeof data.nextBeforeDate === 'string' && /^\d{8}$/.test(data.nextBeforeDate))
              ? data.nextBeforeDate
              : undefined,
        },
      };
    },
  });

export const requestClinicalAction = async (
  encId: string,
  operation: 'prescription' | 'list' | 'detail' | 'attachment' | 'urgency' | 'dau',
  entryId?: string,
  signal?: AbortSignal,
  beforeDate?: string,
  source?: ClinicalAntecedentSource
): Promise<ClinicalActionResult> => {
  if (typeof window === 'undefined' || !/^\d+$/.test(encId) || signal?.aborted) {
    return {
      ok: false,
      error: 'Consulta clínica cancelada o episodio inválido.',
    };
  }
  const first = await requestClinicalActionOnce(
    encId,
    operation,
    entryId,
    signal,
    beforeDate,
    source
  );
  if (
    first.result.ok ||
    !first.fromBridgeReply ||
    !READ_ONLY_ACTION_RETRY_OPS.has(operation) ||
    !first.result.error ||
    !TRANSIENT_ACTION_ERROR_RE.test(first.result.error) ||
    signal?.aborted
  ) {
    return first.result;
  }
  if (!(await waitActionRetry(450, signal))) {
    return { ok: false, error: 'Consulta cancelada.' };
  }
  const second = await requestClinicalActionOnce(
    encId,
    operation,
    entryId,
    signal,
    beforeDate,
    source
  );
  return second.result;
};

const SOURCE_LABELS: Record<ClinicalAntecedentSource, string> = {
  Primaria: 'Atención primaria y urgencia',
  Secundaria: 'Atención secundaria (hospitalizaciones y especialidades)',
};

export const combineProgressiveAntecedentResults = (
  primary: ClinicalActionResult | null,
  secondary: ClinicalActionResult | null
): ClinicalActionResult => {
  const parts: Array<{ source: ClinicalAntecedentSource; value: ClinicalActionResult }> = [];
  if (primary) parts.push({ source: 'Primaria', value: primary });
  if (secondary) parts.push({ source: 'Secundaria', value: secondary });
  const okParts = parts.filter(part => part.value.ok);
  if (!okParts.length) {
    return {
      ok: false,
      error: primary?.error || secondary?.error || 'No se pudieron consultar los antecedentes.',
    };
  }
  const seen = new Set<string>();
  const entries: ClinicalAntecedentEntry[] = [];
  for (const { value } of okParts) {
    for (const entry of value.entries ?? []) {
      const key = JSON.stringify([entry.source, entry.id]);
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
    }
  }
  const warnings = new Set<string>();
  const unavailableSources = new Set<ClinicalAntecedentSource>();
  for (const { source, value } of parts) {
    if (!value.ok) {
      unavailableSources.add(source);
      warnings.add(`${SOURCE_LABELS[source]}: ${value.error || 'No disponible temporalmente.'}`);
      continue;
    }
    for (const w of value.warnings ?? []) warnings.add(w);
    for (const s of value.unavailableSources ?? []) unavailableSources.add(s);
  }
  const anchor = (primary?.ok ? primary : secondary) as ClinicalActionResult;
  return {
    ok: true,
    entries,
    warnings: [...warnings],
    unavailableSources: [...unavailableSources],
    windowStart: anchor.windowStart,
    windowEnd: anchor.windowEnd,
    nextBeforeDate: anchor.nextBeforeDate,
  };
};
