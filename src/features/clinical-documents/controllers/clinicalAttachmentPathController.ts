import { hasNonRutLetter, isValidRut, normalizeRut } from '@/utils/rutUtils';

const FALLBACK_ATTACHMENT_FILE_NAME = 'archivo';

export const normalizeClinicalAttachmentRutKey = (rut: string): string => {
  const trimmed = rut.trim();
  if (hasNonRutLetter(trimmed)) {
    return trimmed
      .toLowerCase()
      .replace(/\./g, '')
      .replace(/[^a-z0-9-]/g, '');
  }

  return trimmed
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/[^0-9k-]/g, '');
};

/**
 * Returns the `patientRutKey` query values needed to read a patient's historical
 * attachments across episodes:
 * - Standard hyphenated RUTs keep a single exact key (`10000117-9`).
 * - Hyphenless valid RUTs also query the canonical hyphenated form.
 * - Foreign passports (e.g. `C6XXXVHG5`) include the legacy pre-passport stripped
 *   key (`65`) so older attachments remain discoverable; callers must filter results
 *   by exact patient identity (`doesClinicalDocumentMatchPatientIdentity`).
 */
export const resolveClinicalAttachmentPatientLookupKeys = (patientRut: string): string[] => {
  const trimmed = patientRut.trim();
  const primary = normalizeClinicalAttachmentRutKey(trimmed);
  if (!primary) return [];

  const keys = new Set<string>([primary]);

  if (hasNonRutLetter(trimmed)) {
    const legacyStripped = trimmed
      .toLowerCase()
      .replace(/\./g, '')
      .replace(/[^0-9k-]/g, '');
    if (legacyStripped && legacyStripped !== primary) {
      keys.add(legacyStripped);
    }
  } else if (!primary.includes('-') && isValidRut(trimmed)) {
    const compact = normalizeRut(trimmed).toLowerCase();
    if (compact.length >= 2) {
      keys.add(`${compact.slice(0, -1)}-${compact.slice(-1)}`);
    }
  }

  return Array.from(keys);
};

export const sanitizeClinicalAttachmentFileName = (fileName: string): string => {
  const sanitized = fileName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/-\./g, '.')
    .replace(/^[._-]+|[._-]+$/g, '');

  return sanitized || FALLBACK_ATTACHMENT_FILE_NAME;
};

const sanitizeClinicalAttachmentPathSegment = (value: string): string =>
  sanitizeClinicalAttachmentFileName(value.replace(/\./g, ''));

export interface BuildClinicalAttachmentStoragePathParams {
  hospitalId: string;
  patientRut: string;
  episodeKey: string;
  attachmentId: string;
  fileName: string;
}

export const buildClinicalAttachmentStoragePath = ({
  hospitalId,
  patientRut,
  episodeKey,
  attachmentId,
  fileName,
}: BuildClinicalAttachmentStoragePathParams): string =>
  [
    'clinical-attachments',
    sanitizeClinicalAttachmentFileName(hospitalId.toLowerCase()),
    normalizeClinicalAttachmentRutKey(patientRut),
    sanitizeClinicalAttachmentPathSegment(episodeKey),
    sanitizeClinicalAttachmentFileName(attachmentId),
    sanitizeClinicalAttachmentFileName(fileName),
  ].join('/');
