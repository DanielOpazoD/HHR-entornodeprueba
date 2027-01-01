import { verifyClinicalResponse, validClinicalRows } from '../contracts/clinicalReadEvidence';
import type { ClinicalReadErrorCode } from '@/types/domain/rayenSync';
import { decodeClinicalReadFailure } from '../contracts/clinicalReadError';
import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';
import { CLINICAL_READ_TIMEOUT_MS } from '../contracts/clinicalReadPolicy';
import type {
  RayenClinicalAlertsResult,
  RayenDeviceReportResult,
  RayenFluidBalanceResult,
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

/** Every channel checks each collection once, before exposing a verified empty list. */
const rows = (value: unknown) => (validClinicalRows(value) ? value : undefined);

export const mapDeviceReportPayload = (data: Record<string, unknown>): RayenDeviceReportResult => {
  const entries = rows(data.entries) as RayenInvasiveDeviceEntry[] | undefined;
  const base64 = typeof data.base64 === 'string' ? data.base64 : '';
  const source = data.source === 'json' || data.source === 'pdf' ? data.source : undefined;
  const valid =
    source === 'json'
      ? !!entries
      : source === 'pdf'
        ? !!base64.trim()
        : !!entries || !!base64.trim();
  const failure = decodeClinicalReadFailure(
    data,
    valid ? undefined : 'La extensión no entregó evidencia válida de dispositivos.'
  );
  if (failure.error) return { base64: '', ...failure };
  return { entries: source === 'pdf' ? undefined : entries, base64, source };
};

export const mapHistoryScalesPayload = (
  data: Record<string, unknown>
): RayenHistoryScalesResult => {
  const events = rows(data.events) as RayenHistoryScaleEvent[] | undefined;
  const nursingActivity = rows(data.nursingActivity) as RayenNursingActivity[] | undefined;
  const vitalEvents = rows(data.vitalEvents) as RayenHistoryVitalEvent[] | undefined;
  const valid =
    events &&
    (data.nursingActivity === undefined || nursingActivity) &&
    (data.vitalEvents === undefined || vitalEvents);
  const failure = decodeClinicalReadFailure(
    data,
    valid ? undefined : 'La extensión no entregó un historial clínico válido.'
  );
  if (failure.error) {
    const partial =
      failure.errorCode === 'invalid_response' ? optionalString(data.intactSeries) : undefined;
    return {
      ...failure,
      nursingActivity: [],
      events: partial === 'events' && events ? events : [],
      ...(partial && { vitalEvents: partial === 'vitalEvents' && vitalEvents ? vitalEvents : [] }),
    };
  }
  // A partial projection can carry positive observations but never prove absence,
  // even if a relay also forwards the original request's full date range.
  const limited = [data.partialVitals, data.incrementalOnly].some(
    flag => flag !== undefined && flag !== false
  );
  const days = data.effectiveLookbackDays;
  return {
    events: events ?? [],
    nursingActivity: nursingActivity ?? [],
    ...(vitalEvents && { vitalEvents }),
    effectiveLookbackDays:
      typeof days === 'number' && Number.isSafeInteger(days) && days > 0 ? days : undefined,
    coverageWindowStartIsoDay: limited ? undefined : optionalString(data.coverageWindowStartIsoDay),
    coverageWindowEndIsoDay: limited ? undefined : optionalString(data.coverageWindowEndIsoDay),
  };
};

export const mapScalesFormsPayload = (data: Record<string, unknown>): RayenScalesFormsResult => {
  const forms = rows(data.forms);
  return {
    forms: forms ?? [],
    ...decodeClinicalReadFailure(
      data,
      forms ? undefined : 'La extensión no entregó formularios clínicos válidos.'
    ),
  };
};

export const mapClinicalAlertsPayload = (
  data: Record<string, unknown>
): RayenClinicalAlertsResult => {
  const alerts = rows(data.alerts);
  const skipped = data.skipped === true;
  const valid = skipped || ((data.skipped === undefined || data.skipped === false) && alerts);
  return {
    alerts: skipped ? [] : (alerts ?? []),
    ...(skipped && { skipped: true }),
    ...decodeClinicalReadFailure(
      data,
      valid ? undefined : 'La extensión no entregó alertas válidas.'
    ),
  };
};

export const mapFluidBalancePayload = (
  data: Record<string, unknown>
): RayenFluidBalanceResult & { windowStart: string } => {
  const entries = rows(data.entries);
  const censusDate = typeof data.censusDate === 'string' ? data.censusDate : '';
  return {
    entries: entries ?? [],
    censusDate,
    windowStart: optionalString(data.windowStartIsoDay) ?? '',
    ...decodeClinicalReadFailure(
      data,
      entries && censusDate ? undefined : 'La extensión no entregó un balance verificable.'
    ),
  };
};

/** Every balance entry of the last `lookbackDays` days; older extensions never answer this. */
export const requestFluidBalance = (
  encId: string,
  fecha: string,
  lookbackDays: number,
  signal?: AbortSignal
) =>
  requestViaBridgeChannel<ReturnType<typeof mapFluidBalancePayload>>({
    prefix: 'fluid-balance',
    requestType: 'HHR_RAYEN_FLUID_BALANCE_REQUEST',
    resultType: 'HHR_RAYEN_FLUID_BALANCE_RESULT',
    payload: { encId, fecha, lookbackDays },
    timeoutMs: CLINICAL_READ_TIMEOUT_MS,
    signal,
    onDispatchError: () => ({
      entries: [],
      censusDate: fecha,
      windowStart: '',
      error: 'No se pudo consultar la extensión.',
      errorCode: 'source_unavailable',
    }),
    onTimeout: () => ({
      entries: [],
      censusDate: fecha,
      windowStart: '',
      error: 'Eloísa tardó demasiado en entregar el balance.',
      errorCode: 'source_timeout',
    }),
    mapResult: data => mapFluidBalancePayload(verifyClinicalResponse(data, encId, fecha)),
  });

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
  if (options.censusDate !== undefined && options.censusDate !== fecha) {
    return Promise.resolve(
      allSectionsFailed('La fecha del censo no coincide con la solicitud.', 'invalid_request')
    );
  }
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
    onDispatchError: () =>
      allSectionsFailed('No se pudo consultar la extensión.', 'source_unavailable'),
    onTimeout: () =>
      allSectionsFailed(
        'Tiempo de espera agotado leyendo el paquete clínico del paciente.',
        'source_timeout'
      ),
    mapResult: data => {
      // Only section errors are independent. A failed envelope cannot vouch for any payload.
      const failure = decodeClinicalReadFailure(verifyClinicalResponse(data, encId, fecha));
      const section = (key: keyof RayenPatientClinicalBundle) =>
        verifyClinicalResponse(data[key], encId, fecha, key);
      if (failure.error) return allSectionsFailed(failure.error, failure.errorCode ?? 'unexpected');
      return {
        devices: mapDeviceReportPayload(section('devices')),
        history: mapHistoryScalesPayload(section('history')),
        forms: mapScalesFormsPayload(section('forms')),
        ...(data.fluidBalance !== undefined
          ? { fluidBalance: mapFluidBalancePayload(section('fluidBalance')) }
          : {}),
        ...(data.alerts !== undefined
          ? { alerts: mapClinicalAlertsPayload(section('alerts')) }
          : {}),
      };
    },
  });
};
