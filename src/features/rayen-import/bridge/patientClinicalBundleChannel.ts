import type { ClinicalReadErrorCode } from '@/types/domain/rayenSync';
import { decodeClinicalReadFailure } from '../contracts/clinicalReadError';
import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';
import { CLINICAL_READ_TIMEOUT_MS } from '../contracts/clinicalReadPolicy';
import type {
  RayenClinicalAlertsResult,
  RayenDeviceReportResult,
  RayenHistoryScaleEvent,
  RayenHistoryScalesResult,
  RayenHistoryVitalEvent,
  RayenPatientClinicalBundle,
  RayenScalesFormsResult,
} from '../contracts/patientClinicalBundle';
import type { RayenNursingActivity } from '../contracts/nursingShiftInference';
import type { RayenInvasiveDeviceEntry } from '../mapping/mapDeviceToInstance';

export const RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE =
  'HHR_RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST';
export const RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE = 'HHR_RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT';

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/** Normalizadores de cada sección — la MISMA forma que los canales individuales. */
export const mapDeviceReportPayload = (data: Record<string, unknown>): RayenDeviceReportResult => ({
  entries: Array.isArray(data.entries) ? (data.entries as RayenInvasiveDeviceEntry[]) : undefined,
  base64: typeof data.base64 === 'string' ? data.base64 : '',
  source: data.source === 'json' || data.source === 'pdf' ? data.source : undefined,
  ...decodeClinicalReadFailure(
    data,
    Array.isArray(data.entries) ||
      (typeof data.base64 === 'string' && data.base64.trim().length > 0)
      ? undefined
      : 'La extensión no entregó evidencia válida de dispositivos.'
  ),
});

export const mapHistoryScalesPayload = (
  data: Record<string, unknown>
): RayenHistoryScalesResult => ({
  events: Array.isArray(data.events) ? (data.events as RayenHistoryScaleEvent[]) : [],
  nursingActivity: Array.isArray(data.nursingActivity)
    ? (data.nursingActivity as RayenNursingActivity[])
    : [],
  ...(Array.isArray(data.vitalEvents)
    ? { vitalEvents: data.vitalEvents as RayenHistoryVitalEvent[] }
    : {}),
  effectiveLookbackDays: Number.isFinite(Number(data.effectiveLookbackDays))
    ? Number(data.effectiveLookbackDays)
    : undefined,
  coverageWindowStartIsoDay: optionalString(data.coverageWindowStartIsoDay),
  coverageWindowEndIsoDay: optionalString(data.coverageWindowEndIsoDay),
  ...decodeClinicalReadFailure(
    data,
    Array.isArray(data.events) &&
      (data.nursingActivity === undefined || Array.isArray(data.nursingActivity)) &&
      (data.vitalEvents === undefined || Array.isArray(data.vitalEvents))
      ? undefined
      : 'La extensión no entregó un historial clínico válido.'
  ),
});

export const mapScalesFormsPayload = (data: Record<string, unknown>): RayenScalesFormsResult => ({
  forms: Array.isArray(data.forms) ? (data.forms as unknown[]) : [],
  ...decodeClinicalReadFailure(
    data,
    Array.isArray(data.forms) ? undefined : 'La extensión no entregó formularios clínicos válidos.'
  ),
});

export const mapClinicalAlertsPayload = (
  data: Record<string, unknown>
): RayenClinicalAlertsResult => ({
  alerts: Array.isArray(data.alerts) ? data.alerts : [],
  ...(data.skipped === true ? { skipped: true } : {}),
  ...decodeClinicalReadFailure(
    data,
    Array.isArray(data.alerts) || data.skipped === true
      ? undefined
      : 'La extensión no entregó alertas válidas.'
  ),
});

export const mapFluidBalancePayload = (data: Record<string, unknown>) => ({
  entries: Array.isArray(data.entries) ? data.entries : [],
  censusDate: typeof data.censusDate === 'string' ? data.censusDate : '',
  ...decodeClinicalReadFailure(
    data,
    Array.isArray(data.entries) && typeof data.censusDate === 'string'
      ? undefined
      : 'La extensión no entregó un balance verificable.'
  ),
});

const section = (value: unknown, fallbackError: string): Record<string, unknown> =>
  value && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : { error: fallbackError };

const allSectionsFailed = (
  error: string,
  errorCode: ClinicalReadErrorCode
): RayenPatientClinicalBundle => ({
  devices: { base64: '', error, errorCode },
  history: { events: [], nursingActivity: [], error, errorCode },
  forms: { forms: [], error, errorCode },
});

/**
 * Las tres lecturas clínicas de un paciente en UN solo mensaje a la extensión.
 * Un fallo de mensajería degrada las tres secciones con
 * `{error}` y el caller reintenta cada fuente por su canal individual.
 */
export const requestPatientClinicalBundle = (
  encId: string,
  fecha: string,
  options: { censusDate?: string; lookbackDays?: number } = {},
  // The MV3 worker gives each Eloísa read 45 s. Its aggregate response also needs time to
  // cross the content/page relays; an equal page timeout discards successful sibling sections.
  timeoutMs = CLINICAL_READ_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<RayenPatientClinicalBundle | null> => {
  if (typeof window === 'undefined' || !encId || !fecha) return Promise.resolve(null);
  return requestViaBridgeChannel<RayenPatientClinicalBundle>({
    prefix: 'clinical-bundle',
    requestType: RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE,
    resultType: RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE,
    payload: {
      encId,
      fecha,
      acceptEntries: true,
      censusDate: options.censusDate,
      lookbackDays: options.lookbackDays,
    },
    timeoutMs,
    signal,
    onTimeout: () =>
      allSectionsFailed(
        'Tiempo de espera agotado leyendo el paquete clínico del paciente.',
        'source_timeout'
      ),
    mapResult: data => {
      const relayError = optionalString(data.error);
      if (relayError && !data.devices && !data.history && !data.forms) {
        return allSectionsFailed(
          relayError,
          decodeClinicalReadFailure(data).errorCode ?? 'unexpected'
        );
      }
      const fallback = relayError ?? 'La extensión no entregó esta fuente.';
      return {
        devices: mapDeviceReportPayload(section(data.devices, fallback)),
        history: mapHistoryScalesPayload(section(data.history, fallback)),
        forms: mapScalesFormsPayload(section(data.forms, fallback)),
        ...(data.fluidBalance && typeof data.fluidBalance === 'object'
          ? { fluidBalance: mapFluidBalancePayload(data.fluidBalance as Record<string, unknown>) }
          : {}),
        ...(data.alerts && typeof data.alerts === 'object'
          ? { alerts: mapClinicalAlertsPayload(data.alerts as Record<string, unknown>) }
          : {}),
      };
    },
  });
};
