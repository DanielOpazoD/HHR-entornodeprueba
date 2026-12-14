import {
  mapClinicalAlertsPayload,
  mapDeviceReportPayload,
  mapFluidBalancePayload,
  mapHistoryScalesPayload,
  mapScalesFormsPayload,
  RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE,
  RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE,
} from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import type { ClinicalFillDeps } from '@/features/rayen-import/contracts/clinicalFillContracts';
import { decodeClinicalReadFailure } from '@/features/rayen-import/contracts/clinicalReadError';
import { CLINICAL_READ_TIMEOUT_MS } from '@/features/rayen-import/contracts/clinicalReadPolicy';
import type { RayenPatientClinicalBundle } from '@/features/rayen-import/contracts/patientClinicalBundle';
import {
  collectClinicalFillCandidates,
  type ClinicalFillCandidate,
} from '@/features/rayen-import/domain/clinicalFillCandidates';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { requestViaBridgeChannel } from '@/services/transport/extensionRequestChannel';
import type { DailyRecord } from '@/types/domain/dailyRecord';

type ReadBundle = NonNullable<ClinicalFillDeps['fetchPatientClinicalBundle']>;
type Payload = Record<string, unknown>;

const validRows = (rows: unknown): rows is Payload[] =>
  Array.isArray(rows) &&
  rows.every(row => row !== null && typeof row === 'object' && !Array.isArray(row));

// Reject a broken list before the extension drops unreadable rows. Each reader keeps its
// own semantics for 204, permanent failures and the verified PDF fallback for devices.
export const verifyClinicalListSource = (response: { status: number; data?: unknown }) => {
  const { status, data } = response;
  if (status === 204 || (status === 200 && validRows(data))) return response;
  return { status, data: null };
};

// A broken series cannot certify a history window. Keep the independent series for
// inspection, never staffing or coverage derived from an incomplete history.
export const projectHistory = (
  rows: Payload[],
  project: (data: Payload[]) => { events: unknown[]; vitalEvents: unknown[] }
) => {
  const intact = (key: string) => rows.every(row => row[key] == null || validRows(row[key]));
  const vitals = intact('vitalSignObsResume');
  const instruments = intact('evaluationInstrumentsResume');
  if (vitals && instruments) return project(rows);

  const series = instruments ? 'events' : vitals ? 'vitalEvents' : undefined;
  const partial = {
    error: 'El historial clínico llegó incompleto.',
    errorCode: 'invalid_response',
    events: [],
    vitalEvents: [],
  };
  if (!series) return partial;
  const key = instruments ? 'vitalSignObsResume' : 'evaluationInstrumentsResume';
  const safe = project(rows.map(row => ({ ...row, [key]: [] })));
  return { ...partial, intactSeries: series, [series]: safe[series] };
};

// Snapshot by value. A bed can be reused and can contain a separate crib.
const captureSlot = ({ bedId, clinicalCrib, patient }: ClinicalFillCandidate) =>
  JSON.stringify([
    bedId,
    clinicalCrib,
    patient.documentType,
    patient.rut,
    patient.identityStatus,
    patient.neonatalMaternalRut,
    patient.dischargeVerification?.encounterId === patient.clinicalEpisodeId &&
      patient.dischargeVerification?.nursingEpicrisis === 'confirmed',
  ]);

// The v5 relay forwards sections but can drop top-level status and episode metadata.
// Convert contradictions into section errors before that projection. Recheck at reception.
export const verifyBundleBeforeRelay = (data: Payload, encId: string, fecha: string) => {
  const verify = (raw: unknown, key?: string): Payload => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const value = raw as Payload;
    // v5 does not require an echo. Conflicting metadata must never authorize a result.
    if (
      (value.encId !== undefined && value.encId !== encId) ||
      (value.encounterId !== undefined && value.encounterId !== encId) ||
      (value.fecha !== undefined && value.fecha !== fecha) ||
      (value.censusDate !== undefined && value.censusDate !== fecha)
    ) {
      return { errorCode: 'invalid_request' };
    }
    const failure = decodeClinicalReadFailure(value);
    const series = value.intactSeries;
    if (
      key === 'history' &&
      failure.errorCode === 'invalid_response' &&
      (series === 'events' || series === 'vitalEvents') &&
      validRows(value[series])
    ) {
      return {
        ...failure,
        intactSeries: series,
        events: [],
        vitalEvents: [],
        [series]: value[series],
      };
    }
    if (failure.error) return { ...failure };
    if (
      (value.ok !== undefined && value.ok !== true) ||
      (key !== 'alerts' && value.skipped !== undefined && value.skipped !== false)
    ) {
      return { errorCode: 'unexpected' };
    }
    return value;
  };
  const envelope = verify(data);
  const section = (key: string) => (envelope.errorCode ? envelope : verify(envelope[key], key));
  return {
    devices: section('devices'),
    history: section('history'),
    forms: section('forms'),
    ...(envelope.alerts !== undefined && { alerts: section('alerts') }),
    ...(envelope.fluidBalance !== undefined && { fluidBalance: section('fluidBalance') }),
  };
};

const decodeBundle = (data: Payload, encId: string, fecha: string): RayenPatientClinicalBundle => {
  const safe = verifyBundleBeforeRelay(data, encId, fecha);
  return {
    devices: mapDeviceReportPayload(safe.devices),
    history: mapHistoryScalesPayload(safe.history),
    forms: mapScalesFormsPayload(safe.forms),
    ...(safe.alerts && { alerts: mapClinicalAlertsPayload(safe.alerts) }),
    ...(safe.fluidBalance && { fluidBalance: mapFluidBalancePayload(safe.fluidBalance) }),
  };
};

/** Simulator only. Create once per capture, using the live census accessor, before queuing reads. */
export const createEloisaReaderPrototype = (
  getCensus: () => DailyRecord | null,
  signal: AbortSignal
): ReadBundle => {
  const guard = guardAuthoringSession({ signal });
  const initial = getCensus();
  const day = initial?.date;
  const slots = new Map<string, string | null>();
  if (initial) {
    for (const candidate of collectClinicalFillCandidates(initial)) {
      const id = candidate.patient.clinicalEpisodeId;
      if (id) slots.set(id, slots.has(id) ? null : captureSlot(candidate));
    }
  }

  return async (encId, fecha, { censusDate, lookbackDays }) => {
    const check = () => {
      const current = getCensus();
      const matches = current && collectClinicalFillCandidates(current, [encId]);
      if (
        !guard.session.ownerKey ||
        !guard.session.generation ||
        !guard.isCurrent() ||
        !day ||
        fecha !== day ||
        (censusDate !== undefined && censusDate !== day) ||
        current?.date !== day ||
        matches?.length !== 1 ||
        captureSlot(matches[0]) !== slots.get(encId)
      ) {
        throw new DOMException(
          'La lectura ya no corresponde a esta sesión o episodio.',
          'AbortError'
        );
      }
    };
    check();
    const result = await requestViaBridgeChannel({
      prefix: 'clinical-bundle',
      requestType: RAYEN_PATIENT_CLINICAL_BUNDLE_REQUEST_TYPE,
      resultType: RAYEN_PATIENT_CLINICAL_BUNDLE_RESULT_TYPE,
      payload: { encId, fecha, acceptEntries: true, censusDate, lookbackDays },
      timeoutMs: CLINICAL_READ_TIMEOUT_MS,
      signal,
      onTimeout: () => decodeBundle({ errorCode: 'source_timeout' }, encId, fecha),
      onDispatchError: () => decodeBundle({ errorCode: 'source_unavailable' }, encId, fecha),
      mapResult: data => decodeBundle(data, encId, fecha),
    });
    check();
    return result;
  };
};
