import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import type { PatientData } from '@/types/domain/patient';

const IGNORED_SLOT_AND_NAME_KEYS = new Set([
  'bedId',
  'bedName',
  'location',
  'clinicalCrib',
  'patientName',
  'firstName',
  'lastName',
  'secondLastName',
  'namePartsSource',
  'identityStatus',
]);

export const normalizePatientNameKey = (name?: string): string =>
  (name ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase();

// Keys are already trimmed and whitespace-normalized. Match complete tokens only.
const hasContiguousTokenSequence = (name: string, part: string) =>
  (' ' + name + ' ').includes(' ' + part + ' ');

const stableSerializeValue = (value: unknown, seen = new WeakSet<object>()): string => {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value !== 'object') return 'null';
  if (seen.has(value)) return '"[circular]"';
  seen.add(value);
  if (Array.isArray(value)) {
    return `[${value.map(item => stableSerializeValue(item, seen)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${stableSerializeValue(entryValue, seen)}`).join(',')}}`;
};

const hasOccupiedLegacyPayload = (subject: Partial<PatientData>): boolean => {
  const normalizedSex = subject.biologicalSex?.trim() || '';
  return Boolean(
    subject.clinicalEpisodeId?.trim() ||
    subject.patientName?.trim() ||
    subject.firstName?.trim() ||
    subject.lastName?.trim() ||
    subject.secondLastName?.trim() ||
    subject.rut?.trim() ||
    subject.birthDate?.trim() ||
    (normalizedSex && normalizedSex !== 'Indeterminado') ||
    subject.firstSeenDate?.trim() ||
    subject.admissionDate?.trim() ||
    subject.admissionTime?.trim() ||
    subject.neonatalMaternalRut?.trim() ||
    subject.isUPC ||
    subject.upcChecklist ||
    subject.pathology?.trim() ||
    subject.diagnosisComments?.trim() ||
    subject.status ||
    subject.devices?.length
  );
};

const serializeLegacySubjectRest = (subject: Partial<PatientData>): string => {
  const normalized: Record<string, unknown> = {
    documentType: subject.documentType?.trim() || 'RUT',
  };
  for (const [key, rawValue] of Object.entries(subject)) {
    if (IGNORED_SLOT_AND_NAME_KEYS.has(key) || rawValue === undefined) {
      continue;
    }
    if (key === 'documentType') {
      normalized.documentType = typeof rawValue === 'string' ? rawValue.trim() || 'RUT' : 'RUT';
      continue;
    }
    normalized[key] = typeof rawValue === 'string' ? rawValue.trim() : rawValue;
  }
  return stableSerializeValue(normalized);
};

const serializeNameParts = (subject: Partial<PatientData>): string =>
  JSON.stringify([
    subject.firstName?.trim() || '',
    subject.lastName?.trim() || '',
    subject.secondLastName?.trim() || '',
    subject.namePartsSource || '',
    subject.identityStatus || '',
  ]);

/**
 * Fingerprints the patient occupying a clicked UPC cell even when the name is still empty
 * (e.g. a bed or crib with only RUT/document and clinicalEpisodeId) so turnover during a
 * deferred load or retry never opens the round on a replacement patient, while completing only
 * the name of the same accredited or legacy episode preserves the pending open.
 */
export const resolveUpcCellSubjectIdentity = (
  subject?: Partial<PatientData> | null
): string | null => {
  if (!subject) return null;
  const episode = resolveAccreditedClinicalEpisodeId(subject);
  if (episode) return episode;
  if (!hasOccupiedLegacyPayload(subject)) {
    return null;
  }
  const docType = subject.documentType?.trim() || 'RUT';
  const rut = subject.rut?.trim() || '';
  const name = subject.patientName?.trim() || '';
  const nameParts = serializeNameParts(subject);
  const rest = serializeLegacySubjectRest(subject);
  return JSON.stringify([
    'legacy',
    subject.clinicalEpisodeId?.trim() || '',
    docType,
    rut,
    name,
    nameParts,
    rest,
  ]);
};

export type LegacyUpcSubjectTuple = [
  tag: 'legacy',
  episode: string,
  docType: string,
  rut: string,
  name: string,
  nameParts: string,
  rest: string,
];

export const parseLegacyUpcSubjectTuple = (
  identity: string | null
): LegacyUpcSubjectTuple | null => {
  if (!identity || !identity.startsWith('["legacy",')) {
    return null;
  }
  try {
    return JSON.parse(identity) as LegacyUpcSubjectTuple;
  } catch {
    return null;
  }
};

export const isLegacyUpcSubjectIdentity = (identity: string | null): boolean =>
  parseLegacyUpcSubjectTuple(identity) !== null;

// The last two entries describe the source and status, not names.
const readNameParts = (json: string) => {
  const parts: unknown = JSON.parse(json);
  if (!Array.isArray(parts) || parts.length !== 5 || !parts.every(part => typeof part === 'string'))
    return null;
  return parts.slice(0, 3).map(normalizePatientNameKey);
};

export const isSameUpcCellSubjectIdentity = (
  expected: string | null,
  current: string | null
): boolean => {
  if (expected === current) return true;
  const expectedTuple = parseLegacyUpcSubjectTuple(expected);
  const currentTuple = parseLegacyUpcSubjectTuple(current);
  if (!expectedTuple || !currentTuple) {
    return false;
  }
  const [, episode, docType, rut, name, parts, rest] = expectedTuple;
  const [, nextEpisode, nextDocType, nextRut, nextName, nextParts, nextRest] = currentTuple;
  if (
    name ||
    !nextName ||
    episode !== nextEpisode ||
    docType !== nextDocType ||
    rut !== nextRut ||
    rest !== nextRest
  )
    return false;
  try {
    const previous = readNameParts(parts);
    const currentParts = readNameParts(nextParts);
    if (!previous || !currentParts || (!episode && !rut && !previous.some(Boolean))) return false;
    const fullName = normalizePatientNameKey(nextName);
    return previous.every(
      (part, index) =>
        !part ||
        ((!currentParts[index] || currentParts[index] === part) &&
          hasContiguousTokenSequence(fullName, part))
    );
  } catch {
    return false;
  }
};
