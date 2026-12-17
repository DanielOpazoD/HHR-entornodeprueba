import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';
import type {
  SyslabDetailsResponse,
  SyslabPdfDownloadProgress,
  SyslabPdfDownloadResult,
  SyslabSearchResponse,
} from '@/types/domain/labExamTypes';

const OPERATIONS = {
  status: 'STATUS',
  openLogin: 'LOGIN_OPEN',
  search: 'SEARCH',
  details: 'DETAILS',
  pdf: 'PDF',
  pdfBundle: 'PDF_BUNDLE',
} as const;

interface SyslabExtensionResponse {
  bridgeAvailable: boolean;
  response?: Record<string, unknown>;
  error?: string;
}

export interface SyslabExtensionStatus {
  bridgeAvailable: boolean;
  connected: boolean;
  /** A fresh, patient-free request reached the official Syslab form. */
  networkVerified?: boolean;
  loginRequired: boolean;
  message: string;
}

export interface SyslabLoginWindowResult {
  bridgeAvailable: boolean;
  opened: boolean;
  error?: string;
}

/** Syslab searches by the numeric RUT body, without verifier digit. */
export const cleanRutForSyslab = (rut: string): string =>
  rut.replace(/\./g, '').replace(/-.*$/, '').replace(/\D/g, '').trim();

const requestExtension = (
  operation: keyof typeof OPERATIONS,
  payload: Record<string, unknown> = {},
  timeoutMs = 3_000,
  {
    signal,
    onProgress,
  }: { signal?: AbortSignal; onProgress?: (progress: SyslabPdfDownloadProgress) => void } = {}
): Promise<SyslabExtensionResponse> => {
  if (typeof window === 'undefined') return Promise.resolve({ bridgeAvailable: false });
  const type = `HHR_RAYEN_SYSLAB_${OPERATIONS[operation]}`;
  // An old extension gets 250 ms to acknowledge discovery. ACK never extends the network deadline.
  const probe = operation === 'status' && payload.verifyNetwork === true;
  const deadline = performance.now() + timeoutMs;
  const unavailable = () => ({ bridgeAvailable: false });
  return requestViaBridgeChannel<SyslabExtensionResponse>({
    prefix: `syslab-${operation}`,
    requestType: `${type}_REQUEST`,
    resultType: `${type}_RESULT`,
    payload,
    timeoutMs: probe ? Math.min(250, timeoutMs) : timeoutMs,
    signal,
    onTimeout: unavailable,
    onUpdate: (data, waitFor) => {
      if (probe && data.type === 'HHR_RAYEN_SYSLAB_STATUS_ACK') {
        waitFor(Math.max(0, deadline - performance.now()));
        return;
      }
      if (operation !== 'pdfBundle' || data.type !== 'HHR_RAYEN_SYSLAB_PDF_BUNDLE_PROGRESS') return;
      const progress = data.progress as Record<string, unknown> | undefined;
      const phase = progress?.phase;
      if (
        onProgress &&
        (phase === 'validating' || phase === 'merging' || phase === 'downloading')
      ) {
        onProgress({
          phase,
          completed: Number(progress?.completed) || 0,
          total: Number(progress?.total) || 0,
          pageCount: Number(progress?.pageCount) || 0,
        });
      }
    },
    mapResult: data => ({
      bridgeAvailable: true,
      response:
        data.response && typeof data.response === 'object'
          ? (data.response as Record<string, unknown>)
          : undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
    }),
  });
};

const responseError = (result: SyslabExtensionResponse, fallback: string): string | null => {
  if (result.error) return result.error;
  const error = result.response?.error;
  return typeof error === 'string' && error.trim() ? error : result.response ? null : fallback;
};

export const requestSyslabExtensionStatus = async (
  timeoutMs?: number,
  verifyNetwork = false
): Promise<SyslabExtensionStatus> => {
  const result = await requestExtension(
    'status',
    verifyNetwork ? { verifyNetwork: true } : {},
    timeoutMs
  );
  if (!result.bridgeAvailable) {
    return {
      bridgeAvailable: false,
      connected: false,
      loginRequired: false,
      message: 'La extensión Eloísa no respondió.',
    };
  }

  const response = result.response;
  const error = responseError(result, 'No se pudo comprobar Syslab.');
  const connected = !error && response?.connected === true;
  return {
    bridgeAvailable: true,
    connected,
    ...(verifyNetwork ? { networkVerified: response?.networkVerified === true } : {}),
    loginRequired: response?.loginRequired === true || response?.status === 'login-required',
    message:
      error ||
      (typeof response?.message === 'string' ? response.message : '') ||
      (connected ? 'Sesión de Syslab activa.' : 'Syslab no está disponible.'),
  };
};

export const openSyslabLoginWindow = async (): Promise<SyslabLoginWindowResult> => {
  const result = await requestExtension('openLogin');
  if (!result.bridgeAvailable) {
    return { bridgeAvailable: false, opened: false, error: 'La extensión Eloísa no respondió.' };
  }
  const error = responseError(result, 'La extensión no pudo abrir el acceso a Syslab.');
  return {
    bridgeAvailable: true,
    opened: result.response?.opened === true,
    ...(error ? { error } : {}),
  };
};

export const searchSyslabThroughExtension = async (
  rut: string,
  networkProbe?: SyslabExtensionStatus
): Promise<{ bridgeAvailable: boolean; data?: SyslabSearchResponse; error?: string }> => {
  const rutBody = cleanRutForSyslab(rut);
  if (!/^\d{5,9}$/.test(rutBody)) {
    return { bridgeAvailable: true, error: 'El RUT seleccionado no es válido para Syslab.' };
  }
  // In automatic mode the network probe just checked the session for this search.
  const status = networkProbe ?? (await requestSyslabExtensionStatus(1_000));
  if (!status.bridgeAvailable) return { bridgeAvailable: false };
  if (!status.connected || (networkProbe && !status.networkVerified)) {
    return {
      bridgeAvailable: true,
      error: status.message,
    };
  }
  const result = await requestExtension('search', { rutBody, rutDisplay: rut }, 40_000);
  if (!result.bridgeAvailable) return { bridgeAvailable: false };
  const error = responseError(result, 'La extensión no pudo consultar Syslab.');
  if (error) return { bridgeAvailable: true, error };

  const response = result.response;
  const batchId = typeof response?.batchId === 'string' ? response.batchId : '';
  const responseRutBody = cleanRutForSyslab(String(response?.rutBody || ''));
  if (!batchId || !/^[0-9a-f-]{36}$/i.test(batchId) || responseRutBody !== rutBody) {
    return {
      bridgeAvailable: true,
      error: 'Syslab no confirmó que los resultados correspondan al RUT seleccionado.',
    };
  }
  const exams = (Array.isArray(response?.exams) ? response.exams : []).filter(value =>
    /^\d+$/.test(String((value as Record<string, unknown>).id || ''))
  );
  return {
    bridgeAvailable: true,
    data: {
      success: response?.ok === true,
      data: exams.map(value => {
        const exam = value as Record<string, unknown>;
        const id = String(exam.id || '');
        return {
          id,
          link: `hhr-syslab-extension://batch/${batchId}/exam/${id}`,
          date: String(exam.date || ''),
          time: String(exam.time || ''),
          patientName: String(exam.patientName || ''),
          origin: String(exam.origin || ''),
          exams: Array.isArray(exam.exams) ? exam.exams.map(String) : [],
          ...(typeof exam.validationSignature === 'string' && exam.validationSignature
            ? { validationSignature: exam.validationSignature }
            : {}),
        };
      }),
      ...(typeof response?.error === 'string' ? { error: response.error } : {}),
    } as SyslabSearchResponse,
  };
};

const validateReportLinks = (links: string[], action: 'analizar' | 'descargar') => {
  if (!links.length) throw new Error('Selecciona uno o más informes de laboratorio.');
  if (links.length > 24) throw new Error(`Puedes ${action} como máximo 24 informes por operación.`);
  if (links.some(link => !isSyslabExtensionLink(link)))
    throw new Error(
      'La selección de laboratorio contiene un informe no válido. Actualiza el visor.'
    );
};

const requireResponse = (result: SyslabExtensionResponse, fallback: string) => {
  if (!result.bridgeAvailable)
    throw new Error('La extensión Eloísa dejó de responder. Recarga HHR y vuelve a intentarlo.');
  const error = responseError(result, fallback);
  if (error || !result.response) throw new Error(error || fallback);
  return result.response;
};

export const fetchSyslabDetailsThroughExtension = async (
  links: string[],
  signal?: AbortSignal
): Promise<SyslabDetailsResponse> => {
  validateReportLinks(links, 'analizar');
  const response = requireResponse(
    await requestExtension('details', { links }, 10 * 60_000, { signal }),
    'La extensión no pudo leer los informes de Syslab.'
  );
  const analysis = response.analysis as
    | { reports?: Array<{ examId?: unknown; findings?: unknown[] }>; omittedExamIds?: unknown[] }
    | undefined;
  const reports = Array.isArray(analysis?.reports) ? analysis.reports : [];
  const linksByExamId = new Map(links.map(link => [link.match(/\/exam\/(\d+)$/)?.[1] || '', link]));
  return {
    success: response.ok === true,
    ...(analysis?.omittedExamIds?.length
      ? {
          omittedUrls: analysis.omittedExamIds.map(id => linksByExamId.get(String(id)) || ''),
        }
      : {}),
    data: reports.map(report => ({
      url: linksByExamId.get(String(report.examId || '')) || '',
      findings: Array.isArray(report.findings) ? report.findings : [],
    })),
  } as SyslabDetailsResponse;
};

export const openSyslabPdfThroughExtension = async (link: string): Promise<void> => {
  const response = requireResponse(
    await requestExtension('pdf', { link }, 95_000),
    'La extensión no pudo abrir el informe de Syslab.'
  );
  if (response.ok !== true) throw new Error('Syslab no pudo abrir el informe solicitado.');
};

export const downloadSyslabPdfBundleThroughExtension = async (
  links: string[],
  onProgress?: (progress: SyslabPdfDownloadProgress) => void,
  signal?: AbortSignal
): Promise<SyslabPdfDownloadResult> => {
  validateReportLinks(links, 'descargar');
  const availability = await requestExtension('status', {}, 2_000, { signal });
  if (!availability.bridgeAvailable) {
    throw new Error('La extensión Eloísa no respondió. Recárgala y vuelve a abrir HHR.');
  }
  const availabilityError = responseError(
    availability,
    'La extensión no pudo comprobar la descarga conjunta.'
  );
  if (availabilityError) throw new Error(availabilityError);
  if (availability.response?.pdfBundleSupported !== true) {
    throw new Error(
      'La extensión Eloísa abierta no incluye la descarga conjunta. Recarga la extensión y luego recarga HHR.'
    );
  }

  const response = requireResponse(
    await requestExtension('pdfBundle', { links }, 10 * 60_000, { onProgress, signal }),
    'La extensión no pudo descargar los informes de Syslab.'
  );
  if (response.ok !== true) {
    throw new Error('Syslab no pudo preparar la descarga solicitada.');
  }
  const filename = typeof response.filename === 'string' ? response.filename : '';
  const reportCount = Number(response.reportCount);
  const pageCount = Number(response.pageCount);
  if (!filename || !Number.isInteger(reportCount) || !Number.isInteger(pageCount)) {
    return {
      filename: 'Examenes_Syslab_seleccionados.pdf',
      reportCount: links.length,
      pageCount: 0,
      legacyExtension: true,
    };
  }
  return { filename, reportCount, pageCount };
};

export const isSyslabExtensionLink = (link: string): boolean =>
  /^hhr-syslab-extension:\/\/batch\/[0-9a-f-]{36}\/exam\/\d+$/i.test(link);
