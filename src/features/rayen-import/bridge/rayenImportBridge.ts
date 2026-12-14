import { verifyClinicalResponse } from '../contracts/clinicalReadEvidence';
import type {
  RayenDeviceReportResult,
  RayenHistoryScalesResult,
  RayenScalesFormsResult,
} from '../contracts/patientClinicalBundle';
import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';
import { CLINICAL_READ_TIMEOUT_MS, CUDYR_READ_TIMEOUT_MS } from '../contracts/clinicalReadPolicy';
import {
  mapDeviceReportPayload,
  mapHistoryScalesPayload,
  mapScalesFormsPayload,
} from './patientClinicalBundleChannel';
import type { EgresoLookupResult, EgresoLookupTarget } from '../contracts/egresoLookup';
import { isEgresoReportRows, type EgresoReportRow } from '../contracts/egresoReport';
import type { RayenCudyrCategoriesResponse, RayenCudyrCategory } from '../contracts/rayenCudyr';

export type {
  RayenCudyrCategoriesResponse,
  RayenCudyrCategory,
  RayenCudyrHistoryEntry,
  RayenCudyrSource,
} from '../contracts/rayenCudyr';

export const RAYEN_EGRESO_LOOKUP_REQUEST_TYPE = 'HHR_RAYEN_EGRESO_LOOKUP_REQUEST';
export const RAYEN_EGRESO_LOOKUP_RESULT_TYPE = 'HHR_RAYEN_EGRESO_LOOKUP_RESULT';
export const RAYEN_EGRESO_REPORT_REQUEST_TYPE = 'HHR_RAYEN_EGRESO_REPORT_REQUEST';
export const RAYEN_EGRESO_REPORT_RESULT_TYPE = 'HHR_RAYEN_EGRESO_REPORT_RESULT';
export const RAYEN_DEVICE_REPORT_REQUEST_TYPE = 'HHR_RAYEN_DEVICE_REPORT_REQUEST';
export const RAYEN_DEVICE_REPORT_RESULT_TYPE = 'HHR_RAYEN_DEVICE_REPORT_RESULT';
export const RAYEN_SCALES_REPORT_REQUEST_TYPE = 'HHR_RAYEN_SCALES_REPORT_REQUEST';
export const RAYEN_SCALES_REPORT_RESULT_TYPE = 'HHR_RAYEN_SCALES_REPORT_RESULT';
export const RAYEN_HISTORY_SCALES_REQUEST_TYPE = 'HHR_RAYEN_HISTORY_SCALES_REQUEST';
export const RAYEN_HISTORY_SCALES_RESULT_TYPE = 'HHR_RAYEN_HISTORY_SCALES_RESULT';
export const RAYEN_CUDYR_CATEGORIES_REQUEST_TYPE = 'HHR_RAYEN_CUDYR_CATEGORIES_REQUEST';
export const RAYEN_CUDYR_CATEGORIES_RESULT_TYPE = 'HHR_RAYEN_CUDYR_CATEGORIES_RESULT';

export type { RayenHistoryScaleEvent } from '../contracts/patientClinicalBundle';
export {
  requestPatientClinicalBundle,
  RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE,
  RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE,
} from './patientClinicalBundleChannel';

/**
 * Ask the extension to look up the egresos of the given RUNs in gestión de camas — used to
 * recover definitive discharges for patients absent from Ficha Médico (late sync). Resolves
 * to `[]` if the extension / gestión de camas tab is unavailable or times out, so the caller
 * degrades gracefully (keeps the inferred discharges).
 */
export const requestEgresoLookup = (
  requested: Array<string | EgresoLookupTarget>,
  timeoutMs = 30000,
  signal?: AbortSignal
): Promise<EgresoLookupResult[]> => {
  if (typeof window === 'undefined' || !Array.isArray(requested) || requested.length === 0) {
    return Promise.resolve([]);
  }
  const targets = requested
    .map(value => (typeof value === 'string' ? { run: value, encounterId: '' } : value))
    .filter(value => value && typeof value.run === 'string');
  return requestViaBridgeChannel({
    prefix: 'egreso',
    requestType: RAYEN_EGRESO_LOOKUP_REQUEST_TYPE,
    resultType: RAYEN_EGRESO_LOOKUP_RESULT_TYPE,
    payload: { runs: targets.map(target => target.run), targets },
    timeoutMs,
    onTimeout: () => [],
    signal,
    mapResult: data => (Array.isArray(data.results) ? (data.results as EgresoLookupResult[]) : []),
  });
};

/**
 * Ask the extension to download + parse the bulk "Alta Administrativa" egreso report for a date
 * range (ISO YYYY-MM-DD) in gestión de camas. A successful empty report is deliberately distinct
 * from an unavailable/timed-out report: callers must not treat failed authority lookup as proof
 * that there were no administrative discharges.
 */
export type EgresoReportRequestResult =
  | { ok: true; rows: EgresoReportRow[] }
  | { ok: false; reason: 'invalid-request' | 'unavailable' | 'timeout' };

export const requestEgresoReport = (
  dateStart: string,
  dateEnd: string,
  timeoutMs = 40000
): Promise<EgresoReportRequestResult> => {
  if (typeof window === 'undefined' || !dateStart || !dateEnd) {
    return Promise.resolve({ ok: false, reason: 'invalid-request' });
  }
  return requestViaBridgeChannel<EgresoReportRequestResult>({
    prefix: 'egreso-report',
    requestType: RAYEN_EGRESO_REPORT_REQUEST_TYPE,
    resultType: RAYEN_EGRESO_REPORT_RESULT_TYPE,
    payload: { dateStart, dateEnd },
    timeoutMs,
    onTimeout: () => ({ ok: false, reason: 'timeout' }),
    mapResult: data =>
      data.ok === true && isEgresoReportRows(data.rows)
        ? { ok: true, rows: data.rows }
        : { ok: false, reason: 'unavailable' },
  });
};

/** Read JSON devices or the daily PDF. An empty string with an error is not evidence of absence. */
export const requestDeviceReport = (
  encId: string,
  fecha: string,
  timeoutMs = CLINICAL_READ_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<RayenDeviceReportResult> => {
  if (typeof window === 'undefined' || !encId || !fecha) {
    return Promise.resolve({
      base64: '',
      error: 'No se pudo solicitar el informe.',
      errorCode: !encId || !fecha ? 'invalid_request' : 'source_unavailable',
    });
  }
  return requestViaBridgeChannel<RayenDeviceReportResult>({
    prefix: 'device',
    requestType: RAYEN_DEVICE_REPORT_REQUEST_TYPE,
    resultType: RAYEN_DEVICE_REPORT_RESULT_TYPE,
    payload: { encId, fecha, acceptEntries: true },
    timeoutMs,
    signal,
    onTimeout: () => ({
      base64: '',
      error: 'Tiempo de espera agotado bajando el PDF de dispositivos.',
      errorCode: 'source_timeout',
    }),
    mapResult: data =>
      mapDeviceReportPayload(verifyClinicalResponse(data, encId, fecha, 'devices')),
  });
};

/** Read the original forms for this episode. A failed read cannot replace verified scales. */
export const requestScalesReport = (
  encId: string,
  timeoutMs = CLINICAL_READ_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<RayenScalesFormsResult> => {
  if (typeof window === 'undefined' || !encId) {
    return Promise.resolve({
      forms: [],
      error: 'No se pudieron solicitar los formularios.',
      errorCode: !encId ? 'invalid_request' : 'source_unavailable',
    });
  }
  return requestViaBridgeChannel<RayenScalesFormsResult>({
    prefix: 'scales',
    requestType: RAYEN_SCALES_REPORT_REQUEST_TYPE,
    resultType: RAYEN_SCALES_REPORT_RESULT_TYPE,
    payload: { encId },
    timeoutMs,
    signal,
    onTimeout: () => ({
      forms: [],
      error: 'Tiempo de espera agotado bajando las escalas de evaluación.',
      errorCode: 'source_timeout',
    }),
    mapResult: data =>
      mapScalesFormsPayload(verifyClinicalResponse(data, encId, undefined, 'forms')),
  });
};

/** Read the history window for the selected census, including same-day reapplications missed by forms. */
export const requestHistoryScales = (
  encId: string,
  censusDate: string,
  optionsOrTimeout: { lookbackDays?: number } | number = {},
  explicitTimeoutMs = CLINICAL_READ_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<RayenHistoryScalesResult> => {
  const options = typeof optionsOrTimeout === 'number' ? {} : optionsOrTimeout;
  const timeoutMs = typeof optionsOrTimeout === 'number' ? optionsOrTimeout : explicitTimeoutMs;
  if (typeof window === 'undefined' || !encId) {
    return Promise.resolve({
      events: [],
      nursingActivity: [],
      error: 'No se pudo solicitar el historial.',
      errorCode: !encId ? 'invalid_request' : 'source_unavailable',
    });
  }
  return requestViaBridgeChannel<RayenHistoryScalesResult>({
    prefix: 'hist-scales',
    requestType: RAYEN_HISTORY_SCALES_REQUEST_TYPE,
    resultType: RAYEN_HISTORY_SCALES_RESULT_TYPE,
    payload: { encId, censusDate, lookbackDays: options.lookbackDays },
    timeoutMs,
    signal,
    onTimeout: () => ({
      events: [],
      nursingActivity: [],
      error: 'Tiempo de espera agotado bajando el historial clínico.',
      errorCode: 'source_timeout',
    }),
    mapResult: data =>
      mapHistoryScalesPayload(verifyClinicalResponse(data, encId, censusDate, 'history')),
  });
};

/**
 * Ask the extension for the CUDYR (CRD) composite result of every patient across Ficha Médico's nurse
 * worklists. Rayen exposes only the aggregate category (e.g. "D3") + datetime per encounter, not the
 * 14 variables. Resolves to `[]` if the extension / Ficha Médico tab is unavailable or times out.
 */
// CUDYR may renew the source session and then perform 45-second backend reads.
// Keep the page deadline above that chain; the clinical-stage watchdog remains the ceiling.
export const requestCudyrCategories = (
  timeoutMs = CUDYR_READ_TIMEOUT_MS,
  signal?: AbortSignal,
  expectedEncounterIds?: readonly string[]
): Promise<RayenCudyrCategoriesResponse> => {
  if (typeof window === 'undefined') {
    return Promise.resolve({ items: [] });
  }
  const normalizedExpectedIds = Array.isArray(expectedEncounterIds)
    ? [...new Set(expectedEncounterIds.map(id => id.trim()).filter(id => /^\d+$/.test(id)))]
    : [];
  return requestViaBridgeChannel<RayenCudyrCategoriesResponse>({
    prefix: 'cudyr',
    requestType: RAYEN_CUDYR_CATEGORIES_REQUEST_TYPE,
    resultType: RAYEN_CUDYR_CATEGORIES_RESULT_TYPE,
    payload: normalizedExpectedIds.length ? { expectedEncounterIds: normalizedExpectedIds } : {},
    timeoutMs,
    signal,
    onTimeout: () => ({ items: [], error: 'Tiempo de espera agotado leyendo CUDYR.' }),
    mapResult: data => ({
      items: Array.isArray(data.items) ? (data.items as RayenCudyrCategory[]) : [],
      source:
        data.source === 'gestion_camas' ||
        data.source === 'gestion_camas+ficha_medico' ||
        data.source === 'ficha_medico'
          ? data.source
          : undefined,
      historyAvailable:
        typeof data.historyAvailable === 'boolean' ? data.historyAvailable : undefined,
      observedEpisodeIds: Array.isArray(data.observedEpisodeIds)
        ? data.observedEpisodeIds.filter((id): id is string => typeof id === 'string')
        : undefined,
      metadataStatus:
        data.metadataStatus === 'complete' || data.metadataStatus === 'partial'
          ? data.metadataStatus
          : undefined,
      warning: typeof data.warning === 'string' ? data.warning : undefined,
      error:
        (typeof data.error === 'string' && data.error) ||
        (Array.isArray(data.items) ? undefined : 'La extensión no entregó una lista CUDYR válida.'),
    }),
  });
};
