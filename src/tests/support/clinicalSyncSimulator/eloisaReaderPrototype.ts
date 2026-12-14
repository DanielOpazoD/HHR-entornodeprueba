import { requestPatientClinicalBundle } from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import {
  verifyClinicalResponse,
  validClinicalRows as validRows,
} from '@/features/rayen-import/contracts/clinicalReadEvidence';
import type { ClinicalFillDeps } from '@/features/rayen-import/contracts/clinicalFillContracts';
import type { RayenPatientClinicalBundle } from '@/features/rayen-import/contracts/patientClinicalBundle';
import {
  collectClinicalFillCandidates,
  type ClinicalFillCandidate,
} from '@/features/rayen-import/domain/clinicalFillCandidates';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { DailyRecord } from '@/types/domain/dailyRecord';

type ReadBundle = NonNullable<ClinicalFillDeps['fetchPatientClinicalBundle']>;
type Payload = Record<string, unknown>;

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
  const verify = (raw: unknown, key?: keyof RayenPatientClinicalBundle) =>
    verifyClinicalResponse(raw, encId, fecha, key);
  const envelope = verify(data);
  const section = (key: keyof RayenPatientClinicalBundle) =>
    envelope.errorCode ? envelope : verify(envelope[key], key);
  return {
    devices: section('devices'),
    history: section('history'),
    forms: section('forms'),
    ...(envelope.alerts !== undefined && { alerts: section('alerts') }),
    ...(envelope.fluidBalance !== undefined && { fluidBalance: section('fluidBalance') }),
  };
};

/** Simulator only. Create once per capture, using the live census accessor, before queuing reads. */
export const createEloisaReaderPrototype = (
  getCensus: () => DailyRecord | null,
  signal: AbortSignal
) => {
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

  const fetchPatientClinicalBundle: ReadBundle = async (
    encId,
    fecha,
    { censusDate, lookbackDays }
  ) => {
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
    const result = await requestPatientClinicalBundle(
      encId,
      fecha,
      { censusDate, lookbackDays },
      undefined,
      signal
    );
    check();
    return result;
  };
  // This is HHR policy. A response from the page cannot override it.
  return { fetchPatientClinicalBundle, riskScaleSource: 'hhr' } as const;
};
