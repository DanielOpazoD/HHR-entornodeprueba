import { postExtensionMessage } from '@/services/transport/postExtensionMessage';
import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';
/**
 * Page side of the audit download. The extension reads Eloísa with its own session and hands the
 * ZIP to this page, which saves it where the person chooses. An extension older than 0.48.71 saves
 * it straight into Downloads instead, and only the counts per RUT come back.
 */
import type { AuditDocumentType, AuditPatientRequest } from '../domain/auditDocumentsRequest';

export const AUDIT_DOCUMENTS_REQUEST_TYPE = 'HHR_RAYEN_AUDIT_DOCUMENTS_REQUEST';
export const AUDIT_DOCUMENTS_CANCEL_TYPE = 'HHR_RAYEN_AUDIT_DOCUMENTS_CANCEL';
export const AUDIT_DOCUMENTS_PROGRESS_TYPE = 'HHR_RAYEN_AUDIT_DOCUMENTS_PROGRESS';
export const AUDIT_DOCUMENTS_RESULT_TYPE = 'HHR_RAYEN_AUDIT_DOCUMENTS_RESULT';
export const AUDIT_DOCUMENTS_ARCHIVE_TYPE = 'HHR_RAYEN_AUDIT_DOCUMENTS_ARCHIVE';
export const AUDIT_DOCUMENTS_MINIMUM_EXTENSION_VERSION = '0.48.65';

/** The extension acknowledges at once; silence means it is missing or older than this feature. */
export const AUDIT_DOCUMENTS_ACK_TIMEOUT_MS = 4_000;
/** Every Eloísa read has a 45 s limit and each one reports progress, so this is ample. */
export const AUDIT_DOCUMENTS_IDLE_TIMEOUT_MS = 120_000;

export type AuditDocumentsPhase = 'accepted' | 'listing' | 'downloading' | 'retrying' | 'packing';

export interface AuditDocumentsProgress {
  phase: AuditDocumentsPhase;
  done: number;
  total: number;
}

export interface AuditDocumentsPatientSummary {
  run: string;
  name: string;
  error?: string;
  hospitalizations: number;
  /** Hospitalizations Eloísa listed without a readable date or a RUT to verify. */
  unverified: number;
  downloaded: number;
  /**
   * Histories of stays that cross the day summer time began, which Eloísa's report cannot build:
   * `reconstructed` carry that day's official daily summary and an HHR annex; `incomplete` lack one.
   */
  reconstructed: number;
  incomplete: number;
  failed: number;
}

export interface AuditDocumentsResult {
  ok: boolean;
  cancelled?: boolean;
  filename?: string;
  documentCount?: number;
  failedCount?: number;
  summary?: AuditDocumentsPatientSummary[];
  error?: string;
  /** The ZIP, still unsaved; absent when an older extension already saved it into Downloads. */
  archive?: Blob;
}

const PHASES: readonly AuditDocumentsPhase[] = [
  'accepted',
  'listing',
  'downloading',
  'retrying',
  'packing',
];

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;

const parseSummary = (value: unknown): AuditDocumentsPatientSummary[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    if (typeof row.run !== 'string' || !row.run) return [];
    return [
      {
        run: row.run,
        name: typeof row.name === 'string' ? row.name : '',
        ...(typeof row.error === 'string' && row.error ? { error: row.error } : {}),
        hospitalizations: count(row.hospitalizations),
        unverified: count(row.unverified),
        downloaded: count(row.downloaded),
        reconstructed: count(row.reconstructed),
        incomplete: count(row.incomplete),
        failed: count(row.failed),
      },
    ];
  });
};

export interface AuditDocumentsRun {
  result: Promise<AuditDocumentsResult>;
  cancel: () => void;
}

export const requestAuditDocuments = ({
  patients,
  documentTypes,
  onProgress,
}: {
  patients: AuditPatientRequest[];
  documentTypes: AuditDocumentType[];
  onProgress: (progress: AuditDocumentsProgress) => void;
}): AuditDocumentsRun => {
  const controller = new AbortController();
  let archive: Blob | undefined;
  let acknowledged = false;
  const cancelled = (): AuditDocumentsResult => ({
    ok: false,
    cancelled: true,
    error: 'Descarga cancelada.',
  });
  const stopDownload = (reqId: string) => {
    // Release the extension's single download slot even on an idle timeout.
    try {
      postExtensionMessage({ type: AUDIT_DOCUMENTS_CANCEL_TYPE, reqId });
    } catch {
      /* Local cancellation still completes if the extension is gone. */
    }
  };
  const result = requestViaBridgeChannel<AuditDocumentsResult>({
    prefix: 'audit-documents',
    requestType: AUDIT_DOCUMENTS_REQUEST_TYPE,
    resultType: AUDIT_DOCUMENTS_RESULT_TYPE,
    payload: { patients, documentTypes, saveInPage: true },
    signal: controller.signal,
    timeoutMs: AUDIT_DOCUMENTS_ACK_TIMEOUT_MS,
    onAbort: reqId => {
      stopDownload(reqId);
      return cancelled();
    },
    onDispatchError: () => ({
      ok: false,
      error: 'No se pudo iniciar la descarga. Recarga HHR y vuelve a intentarlo.',
    }),
    onTimeout: reqId => {
      stopDownload(reqId);
      return {
        ok: false,
        error: acknowledged
          ? 'La extensión Eloísa dejó de responder. Revisa que Ficha Médico siga abierta y vuelve a intentarlo.'
          : 'La extensión Eloísa no respondió. Esta función necesita la versión ' +
            `${AUDIT_DOCUMENTS_MINIMUM_EXTENSION_VERSION} o superior: actualízala y recarga esta página.`,
      };
    },
    onUpdate: (data, waitFor) => {
      if (data.type === AUDIT_DOCUMENTS_ARCHIVE_TYPE && data.blob instanceof Blob)
        archive = data.blob;
      if (data.type !== AUDIT_DOCUMENTS_PROGRESS_TYPE) return;
      // An unknown phase from a newer extension is also proof of life.
      acknowledged = true;
      waitFor(AUDIT_DOCUMENTS_IDLE_TIMEOUT_MS);
      const phase = PHASES.find(candidate => candidate === data.phase);
      if (phase) onProgress({ phase, done: count(data.done), total: count(data.total) });
    },
    mapResult: data =>
      data.cancelled === true
        ? cancelled()
        : {
            ok: data.ok === true,
            filename: typeof data.filename === 'string' ? data.filename : undefined,
            documentCount: count(data.documentCount),
            failedCount: count(data.failedCount),
            summary: parseSummary(data.summary),
            error: typeof data.error === 'string' ? data.error : undefined,
            ...(data.ok === true && archive ? { archive } : {}),
          },
  });
  return { result, cancel: () => controller.abort() };
};
