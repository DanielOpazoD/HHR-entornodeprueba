import type { MasterPatient, HospitalizationEvent } from '@/types/domain/patientMaster';
import { formatRut, isValidRut } from '@/utils/rutUtils';
import { removeAccents } from '@/utils/stringUtils';

const MAX_QUERY_LIMIT = 1000;
const DEFAULT_QUERY_LIMIT = 20;

export const normalizeMasterPatientRut = (rut: string): string | null => {
  if (!rut || !isValidRut(rut)) return null;
  return formatRut(rut).toUpperCase();
};

export const sanitizePatientQueryLimit = (limitCount?: number): number => {
  if (!Number.isFinite(limitCount)) return DEFAULT_QUERY_LIMIT;
  const normalized = Math.trunc(limitCount as number);
  if (normalized < 1) return DEFAULT_QUERY_LIMIT;
  if (normalized > MAX_QUERY_LIMIT) return MAX_QUERY_LIMIT;
  return normalized;
};

/**
 * Normalizes search term for patient queries.
 * Converts to title case to match Firestore stored format (case-sensitive prefix queries).
 */
export const normalizePatientSearchTerm = (term: string): string => {
  const trimmed = term.trim();
  if (!trimmed) return '';
  return trimmed.toLowerCase().replace(/(?:^|\s)\S/g, char => char.toUpperCase());
};

export const normalizePatientSearchText = (term: string): string =>
  removeAccents(term.trim().toLowerCase()).replace(/\s+/g, ' ');

export const tokenizePatientSearchTerm = (term: string): string[] =>
  normalizePatientSearchText(term)
    .split(' ')
    .map(token => token.trim())
    .filter(Boolean);

export const patientMatchesSearchTokens = (
  patient: Pick<MasterPatient, 'fullName' | 'rut'>,
  tokens: string[]
): boolean => {
  if (tokens.length === 0) return false;

  const haystack = normalizePatientSearchText(`${patient.fullName} ${patient.rut}`);
  return tokens.every(token => haystack.includes(token));
};

export const createUpsertPatientCommand = <T extends { rut: string }>(patient: T) => {
  const rut = normalizeMasterPatientRut(patient.rut);
  return rut ? { ...patient, rut } : null;
};

export const createBulkUpsertPatientsCommand = (patients: MasterPatient[]) =>
  patients.map(createUpsertPatientCommand).filter(patient => patient !== null);

export type MasterSyncEntry = Pick<
  MasterPatient,
  | 'rut'
  | 'fullName'
  | 'birthDate'
  | 'forecast'
  | 'gender'
  | 'lastClinicalEpisodeId'
  | 'lastAdmission'
  | 'lastDischarge'
  | 'vitalStatus'
> & { events?: HospitalizationEvent[] };

// Only known, nonempty fields may update the index. A discharge stub must not erase the episode.
export function mergeMasterEntry(entries: Map<string, MasterSyncEntry>, entry: MasterSyncEntry) {
  const rut = normalizeMasterPatientRut(entry.rut);
  if (!rut) return;
  const current: MasterSyncEntry = entries.get(rut) ?? {
    rut,
    fullName: entry.fullName,
    events: [],
  };
  if (entry.fullName) current.fullName = entry.fullName;
  if (entry.birthDate) current.birthDate = entry.birthDate;
  if (entry.forecast) current.forecast = entry.forecast;
  if (entry.gender) current.gender = entry.gender;
  if (entry.lastClinicalEpisodeId) current.lastClinicalEpisodeId = entry.lastClinicalEpisodeId;
  if (entry.lastAdmission) current.lastAdmission = entry.lastAdmission;
  if (entry.lastDischarge) current.lastDischarge = entry.lastDischarge;
  if (entry.vitalStatus) current.vitalStatus = entry.vitalStatus;
  if (entry.events?.length) current.events?.push(...entry.events);
  entries.set(rut, current);
}

// Reconstruction fills gaps; an analyzed name alone cannot replace a confirmed identity.
export function reconstructionPatch(
  patient: MasterPatient,
  saved: MasterPatient | undefined,
  nameConfirmed: boolean
) {
  const patch: Partial<MasterPatient> = {};
  for (const field of [
    'fullName',
    'birthDate',
    'gender',
    'forecast',
    'commune',
    'address',
    'phone',
  ] as const) {
    const value = patient[field]?.trim();
    if (value && !saved?.[field]?.trim()) patch[field] = value;
  }
  if (nameConfirmed && patient.fullName.trim() && saved?.fullName !== patient.fullName)
    patch.fullName = patient.fullName;
  // The timeline links the most recent admission date and episode ID as a pair.
  const { lastAdmission, lastClinicalEpisodeId, lastDischarge } = patient;
  const newer = lastAdmission && lastAdmission > (saved?.lastAdmission ?? '');
  if (newer && (!saved?.lastClinicalEpisodeId || lastClinicalEpisodeId))
    patch.lastAdmission = lastAdmission;
  if (
    lastClinicalEpisodeId &&
    lastClinicalEpisodeId !== saved?.lastClinicalEpisodeId &&
    (newer || (!saved?.lastClinicalEpisodeId && lastAdmission === saved?.lastAdmission))
  )
    patch.lastClinicalEpisodeId = lastClinicalEpisodeId;
  if (lastDischarge && lastDischarge > (saved?.lastDischarge ?? ''))
    patch.lastDischarge = lastDischarge;
  if (
    patient.vitalStatus &&
    (!saved?.vitalStatus ||
      (patient.vitalStatus === 'Fallecido' && saved.vitalStatus !== 'Fallecido'))
  )
    patch.vitalStatus = patient.vitalStatus;
  const previous = saved?.hospitalizations ?? [];
  const additions = patient.hospitalizations?.filter(
    event =>
      !previous.some(
        old => old.id === event.id || (old.type === event.type && old.date === event.date)
      )
  );
  if (additions?.length)
    patch.hospitalizations = previous.concat(
      additions.map(event => {
        const copy = { ...event };
        if (copy.bedName === undefined) delete copy.bedName;
        if (copy.receivingCenter === undefined) delete copy.receivingCenter;
        if (copy.isEvacuation === undefined) delete copy.isEvacuation;
        return copy;
      })
    );
  if (saved?.createdAt == null) patch.createdAt = patient.createdAt;
  if (!Object.keys(patch).length) return null;
  return { ...patch, rut: patient.rut, updatedAt: Date.now() };
}
