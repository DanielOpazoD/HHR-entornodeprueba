import type { SyslabDetailsResponse } from '@/types/domain/labExamTypes';

export interface SyslabDetailsOptions {
  onProgress?: (progress: {
    completed: number;
    total: number;
    status?: 'queued' | 'running';
  }) => void;
  /** Stops scheduling work after a patient change or closing the viewer. */
  isCurrent?: () => boolean;
  signal?: AbortSignal;
}

const DETAILS_BATCH_SIZE = 3;

const orderedBatchDetails = (batch: string[], response: SyslabDetailsResponse) => {
  const byUrl = new Map(response.data.map(detail => [detail.url, detail]));
  const omitted = response.omittedUrls || [];
  const accounted = [...byUrl.keys(), ...omitted];
  if (
    response.data.length !== byUrl.size ||
    accounted.length !== batch.length ||
    new Set(accounted).size !== batch.length ||
    batch.some(url => !accounted.includes(url) || byUrl.get(url)?.error)
  ) {
    throw new Error(
      'Syslab devolvió un lote incompleto o inconsistente. No se mostrará un análisis parcial.'
    );
  }
  return batch.flatMap(url => byUrl.get(url) ?? []);
};

/** Keep each transport request bounded; only publish a complete, matching selection. */
export const readSyslabDetailsInBatches = async (
  links: string[],
  readBatch: (links: string[], signal?: AbortSignal) => Promise<SyslabDetailsResponse>,
  options: SyslabDetailsOptions
): Promise<SyslabDetailsResponse> => {
  const selected = [...new Set(links)];
  const data: SyslabDetailsResponse['data'] = [];
  const omittedUrls: string[] = [];
  const assertCurrent = () => {
    if (options.signal?.aborted || (options.isCurrent && !options.isCurrent())) {
      throw new Error('Análisis cancelado.');
    }
  };
  assertCurrent();
  options.onProgress?.({ completed: 0, total: selected.length });
  for (let offset = 0; offset < selected.length; offset += DETAILS_BATCH_SIZE) {
    assertCurrent();
    const batch = selected.slice(offset, offset + DETAILS_BATCH_SIZE);
    const response = await readBatch(batch, options.signal);
    assertCurrent();
    if (!response.success) {
      return {
        success: false,
        data: [],
        error: response.error || 'No se pudieron leer todos los informes.',
      };
    }
    data.push(...orderedBatchDetails(batch, response));
    omittedUrls.push(...(response.omittedUrls ?? []));
    options.onProgress?.({ completed: offset + batch.length, total: selected.length });
  }
  return { success: true, data, ...(omittedUrls.length ? { omittedUrls } : {}) };
};
