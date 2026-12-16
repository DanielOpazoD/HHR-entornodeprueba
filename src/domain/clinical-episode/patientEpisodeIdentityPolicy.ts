import type { PatientEpisodeContract } from '@/domain/clinical-episode/clinicalEpisodeContracts';
import { removeAccents } from '@/utils/stringUtils';

const normalizeText = (value: unknown): string =>
  removeAccents(String(value ?? ''))
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();

const normalizeScalar = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .toLowerCase();

const resolveEpisodeAnchor = (patient: PatientEpisodeContract): string =>
  normalizeScalar(patient.firstSeenDate || patient.admissionDate);

/**
 * Fail-closed identity check for rebasing data that belongs to one occupied bed slot. A persisted
 * episode id is authoritative. Legacy rows may fall back to the patient plus admission anchor,
 * but a name or RUT alone is never enough to carry clinical data across revisions.
 */
export const hasSamePatientEpisodeIdentity = (
  left: PatientEpisodeContract | null | undefined,
  right: PatientEpisodeContract | null | undefined
): boolean => {
  if (!left || !right) return !left && !right;

  const leftEpisode = normalizeScalar(left.clinicalEpisodeId);
  const rightEpisode = normalizeScalar(right.clinicalEpisodeId);
  if (leftEpisode && rightEpisode) return leftEpisode === rightEpisode;

  const anchor = resolveEpisodeAnchor(left);
  if (!anchor || anchor !== resolveEpisodeAnchor(right)) return false;
  if (normalizeScalar(left.admissionTime) !== normalizeScalar(right.admissionTime)) return false;

  const leftRut = normalizeText(left.rut);
  const rightRut = normalizeText(right.rut);
  if (leftRut || rightRut) return leftRut === rightRut;

  const leftName = normalizeText(left.patientName);
  const rightName = normalizeText(right.patientName);
  if (leftName || rightName) return leftName === rightName;

  // Two anonymous slots can share an anchor, but a one-sided episode cannot identify the other.
  return !leftEpisode && !rightEpisode;
};
