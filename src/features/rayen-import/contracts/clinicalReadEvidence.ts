import { decodeClinicalReadFailure } from './clinicalReadError';
import type { RayenPatientClinicalBundle } from './patientClinicalBundle';

type Payload = Record<string, unknown>;

// Reject sparse, mixed or nested lists before a parser can discard individual rows.
export const validClinicalRows = (rows: unknown): rows is unknown[] => {
  if (!Array.isArray(rows)) return false;
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  }
  return true;
};

/** Validate only the metadata that v5 actually supplies. The bridge verifies origin and reqId. */
export const verifyClinicalResponse = (
  raw: unknown,
  encId: string,
  fecha?: string,
  key?: keyof RayenPatientClinicalBundle
): Payload => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const value = raw as Payload;
  // v5 does not require an echo. Conflicting metadata must never authorize a result.
  if (
    (value.encId !== undefined && value.encId !== encId) ||
    (value.encounterId !== undefined && value.encounterId !== encId) ||
    (fecha !== undefined && value.fecha !== undefined && value.fecha !== fecha) ||
    (fecha !== undefined && value.censusDate !== undefined && value.censusDate !== fecha)
  ) {
    return { errorCode: 'invalid_request' };
  }
  const failure = decodeClinicalReadFailure(value);
  // The v5 individual relay keeps both arrays but drops intactSeries, and older
  // builds drop errorCode as well. Only recognize the exact legacy partial response.
  let series = value.intactSeries;
  if (
    key === 'history' &&
    series === undefined &&
    (value.errorCode === 'invalid_response' ||
      (value.errorCode === undefined &&
        value.error === 'El historial clínico llegó incompleto.')) &&
    validClinicalRows(value.events) &&
    validClinicalRows(value.vitalEvents) &&
    Boolean(value.events.length) !== Boolean(value.vitalEvents.length)
  ) {
    series = value.events.length ? 'events' : 'vitalEvents';
    failure.errorCode = 'invalid_response';
  }
  if (
    key === 'history' &&
    value.ok !== true &&
    value.skipped !== true &&
    failure.errorCode === 'invalid_response' &&
    (series === 'events' || series === 'vitalEvents') &&
    validClinicalRows(value[series])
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
