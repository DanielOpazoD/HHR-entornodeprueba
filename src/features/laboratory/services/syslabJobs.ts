import { resolveCurrentUserAuthHeaders } from '@/services/auth/authRequestHeaders';
import { resolveSantiagoHttpEndpoint } from '@/services/firebase-runtime/santiagoHttpEndpoint';
import { onSessionChange, sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import type {
  LabResultRow,
  SyslabDetailsResponse,
  SyslabExamItem,
} from '@/types/domain/labExamTypes';
import type { SyslabDetailsOptions } from './syslabDetailsBatch';

import type { CensusLabPatient, CensusLabDateRange } from '@/shared/contracts/censusLaboratory';
export type { CensusLabPatient, CensusLabDateRange } from '@/shared/contracts/censusLaboratory';

export interface CensusLabInput {
  patients: CensusLabPatient[];
  censusDate: string;
  dateRange?: CensusLabDateRange;
  force?: boolean;
  offset?: number;
  onlyUnread?: boolean;
}
export interface LaboratoryJob {
  id: string;
  kind: 'details' | 'census';
  status: 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
  createdAt: string;
  finishedAt?: string;
  completed: number;
  total: number;
  errors: string[];
  patients: {
    subjectKey: string;
    status: 'ready' | 'failed';
    pending?: number;
    reports?: number;
    checkedAt?: string;
  }[];
  reportProgress?: { subjectKey: string; completed: number; total: number };
  data?: SyslabDetailsResponse['data'];
  omittedUrls?: string[];
}
export interface CensusLabEntry {
  id: string;
  subjectKey: string;
  exam: SyslabExamItem;
  findings: LabResultRow[];
  revision: string;
  detectedAt: string;
  reviewedAt: string | null;
}
export interface CensusLabState {
  entries: CensusLabEntry[];
  unread: number;
  jobs: LaboratoryJob[];
  nextOffset: number | null;
}

const waitWhileSessionCurrent = (
  ms: number,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<void> =>
  new Promise(resolve => {
    if (!isCurrent()) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', finish);
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const unsubscribe = onSessionChange(finish);
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish);
  });

const parseSyslabJobJson = async <T>(
  response: Response
): Promise<T & { success?: boolean; error?: string }> => {
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new Error('No se pudo consultar la cola del Mac mini.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('La cola del Mac mini devolvió una respuesta no válida.');
  }
  return raw as T & { success?: boolean; error?: string };
};

/** Short authenticated requests only. Long-running work stays on the Mac mini. */
export const requestSyslabJob = async <T>(
  action: string,
  body?: unknown,
  id?: string,
  isCurrent: () => boolean = () => true,
  {
    offset,
    signal,
    rateLimitAttempt = 0,
  }: { offset?: number; signal?: AbortSignal; rateLimitAttempt?: number } = {}
): Promise<T> => {
  const isSessionShown = sessionEpochGuard();
  const isRequestCurrent = () => !signal?.aborted && isCurrent() && isSessionShown();
  const assertCurrent = () => {
    if (!isRequestCurrent()) throw new Error('Consulta cancelada.');
  };
  assertCurrent();
  const headers = await resolveCurrentUserAuthHeaders();
  assertCurrent();
  if (!headers.Authorization) throw new Error('Inicia sesión en HHR para consultar el Mac mini.');
  const controller = new AbortController();
  const unsubscribeSession = onSessionChange(() => controller.abort());
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const query = new URLSearchParams({ action });
    const endpoint = resolveSantiagoHttpEndpoint('syslabProxySantiago', `?${query}`, {
      allowLocalEmulator: true,
    });
    const payload = id ? { id, offset } : body;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      cache: 'no-store',
      redirect: 'error',
    });
    assertCurrent();
    const progressRead =
      action === 'job-status' || action === 'job-result' || action === 'census-state';
    if (response.status === 429 && progressRead && rateLimitAttempt < 3) {
      clearTimeout(timeout);
      unsubscribeSession();
      const requestedSeconds = Number(response.headers.get('Retry-After'));
      const seconds =
        Number.isFinite(requestedSeconds) && requestedSeconds > 0
          ? Math.min(requestedSeconds, 300)
          : 60;
      await waitWhileSessionCurrent(seconds * 1000, isRequestCurrent, signal);
      assertCurrent();
      return requestSyslabJob<T>(action, body, id, isRequestCurrent, {
        offset,
        signal,
        rateLimitAttempt: rateLimitAttempt + 1,
      });
    }
    const value = await parseSyslabJobJson<T>(response);
    assertCurrent();
    if (!response.ok || value.success !== true) {
      throw new Error(value.error || 'No se pudo consultar la cola del Mac mini.');
    }
    return value;
  } catch (error) {
    assertCurrent();
    throw error;
  } finally {
    clearTimeout(timeout);
    unsubscribeSession();
  }
};

const censusPayload = (input: CensusLabInput) => ({
  ...input,
  patients: input.patients.map(({ rutBody, episodeId, admissionDate }) => ({
    rutBody,
    episodeId,
    admissionDate,
  })),
});

export const readCensusLaboratoryState = (
  input: CensusLabInput,
  isCurrent?: () => boolean,
  signal?: AbortSignal
) =>
  requestSyslabJob<CensusLabState>('census-state', censusPayload(input), undefined, isCurrent, {
    signal,
  });

export const createCensusLaboratoryJob = (input: CensusLabInput, isCurrent?: () => boolean) =>
  requestSyslabJob<{ job: LaboratoryJob }>(
    'job-create',
    { kind: 'census', ...censusPayload(input) },
    undefined,
    isCurrent
  );

export const changeLaboratoryJob = (
  id: string,
  action: 'cancel' | 'retry',
  isCurrent?: () => boolean
) => requestSyslabJob<{ job: LaboratoryJob }>(`job-${action}`, {}, id, isCurrent);

export const reviewCensusLaboratoryEntry = (entry: CensusLabEntry, isCurrent?: () => boolean) =>
  requestSyslabJob(
    'census-review',
    { id: entry.id, revision: entry.revision },
    undefined,
    isCurrent
  );

export const readRemoteSyslabDetailsJob = async (
  links: string[],
  options: SyslabDetailsOptions
): Promise<SyslabDetailsResponse> => {
  const isSessionShown = sessionEpochGuard();
  const { signal } = options;
  const isCurrent = () =>
    !signal?.aborted && isSessionShown() && (!options.isCurrent || options.isCurrent());
  const selected = [...new Set(links)];
  const created = await requestSyslabJob<{ job: LaboratoryJob }>(
    'job-create',
    { kind: 'details', links: selected },
    undefined,
    isCurrent
  );
  let job = created.job;
  while (isCurrent()) {
    if (
      !job ||
      !job.id ||
      job.id !== created.job.id ||
      (job.kind !== undefined && job.kind !== 'details') ||
      !Number.isInteger(job.completed) ||
      job.completed < 0 ||
      job.completed > job.total ||
      (job.status === 'completed' && job.completed !== job.total) ||
      job.total !== selected.length
    ) {
      throw new Error('La cola devolvió un progreso no válido.');
    }
    options.onProgress?.({
      completed: job.completed,
      total: job.total,
      ...(job.status === 'queued' || job.status === 'running' ? { status: job.status } : {}),
    });
    if (job.status === 'completed') {
      const response: SyslabDetailsResponse = { success: true, data: [], omittedUrls: [] };
      const seen = new Set<number>();
      const requestedUrl = (index: number) => {
        const url = selected[index];
        if (!Number.isInteger(index) || typeof url !== 'string') {
          throw new Error('Índice de informe no válido.');
        }
        if (seen.has(index)) throw new Error('Página de resultados no válida.');
        seen.add(index);
        return url;
      };
      let offset: number | null = 0;
      do {
        const page: {
          data: { index: number; findings: LabResultRow[] }[];
          omittedIndices: number[];
          nextOffset: number | null;
        } = await requestSyslabJob('job-result', undefined, job.id, isCurrent, { offset, signal });
        response.data.push(
          ...page.data.map(detail => ({
            url: requestedUrl(detail.index),
            findings: detail.findings,
          }))
        );
        response.omittedUrls!.push(...page.omittedIndices.map(requestedUrl));
        if (
          page.nextOffset !== null &&
          (!Number.isInteger(page.nextOffset) ||
            page.nextOffset <= offset ||
            page.nextOffset >= selected.length ||
            (!page.data.length && !page.omittedIndices.length))
        )
          throw new Error('Página de resultados no válida.');
        offset = page.nextOffset;
      } while (offset !== null);
      if (seen.size !== selected.length) {
        throw new Error('Syslab devolvió un lote incompleto. No se mostrará un análisis parcial.');
      }
      return response;
    }
    if (job.status !== 'queued' && job.status !== 'running') {
      throw new Error(
        'No se completó la lectura de informes. Vuelve a intentar; el Mac mini conserva lo leído.'
      );
    }
    await waitWhileSessionCurrent(5_000, isCurrent, signal);
    if (!isCurrent()) break;
    const response = await requestSyslabJob<{ job: LaboratoryJob }>(
      'job-status',
      undefined,
      job.id,
      isCurrent,
      { signal }
    );
    job = response.job;
  }
  throw new Error('Consulta cancelada.');
};
