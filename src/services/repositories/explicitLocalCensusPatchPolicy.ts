import type { DailyRecord } from '@/types/domain/dailyRecord';

import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { hasSamePatientEpisodeIdentity } from '@/domain/clinical-episode/patientEpisodeIdentityPolicy';
import { documentIdentityKey } from '@/utils/rutUtils';

const normalizeEpisodeScalar = (value: unknown): string =>
  String(value || '')
    .trim()
    .toLowerCase();

export const isSameEpisodeForExplicitCensusPatch = (
  remotePatient: DailyRecord['beds'][string] | undefined,
  localPatient: DailyRecord['beds'][string] | undefined
): boolean => {
  if (!remotePatient || !localPatient) {
    return false;
  }

  const remoteEpisodeId = resolveAccreditedClinicalEpisodeId(remotePatient);
  const localEpisodeId = resolveAccreditedClinicalEpisodeId(localPatient);
  if (remoteEpisodeId && localEpisodeId) return remoteEpisodeId === localEpisodeId;
  // During admission/realtime hydration, Firebase may already have the generated
  // episode id while the local optimistic row still only has the legacy tuple or
  // a deterministic legacy_ep_* id. Fall through to the tuple comparison so
  // explicit field edits do not flicker away.

  const anchor = normalizeEpisodeScalar(remotePatient.firstSeenDate || remotePatient.admissionDate);
  if (
    !anchor ||
    anchor !== normalizeEpisodeScalar(localPatient.firstSeenDate || localPatient.admissionDate)
  )
    return false;
  if (
    normalizeEpisodeScalar(remotePatient.admissionTime) !==
    normalizeEpisodeScalar(localPatient.admissionTime)
  )
    return false;

  const remoteDocument = documentIdentityKey(remotePatient.rut, remotePatient.documentType);
  const localDocument = documentIdentityKey(localPatient.rut, localPatient.documentType);
  if (remoteDocument || localDocument) return remoteDocument === localDocument;

  const name = normalizeEpisodeScalar(remotePatient.patientName);
  return !!name && name === normalizeEpisodeScalar(localPatient.patientName);
};

/** A crib edit belongs to both the bed episode and the attached newborn's episode. */
export const hasSameEpisodeAtPath = (
  path: string,
  previous: DailyRecord,
  next: DailyRecord
): boolean => {
  if (!path.startsWith('beds')) return true;
  const [root, bedId, field] = path.split('.');
  if (root !== 'beds' || !bedId) return false;
  const left = previous.beds[bedId];
  const right = next.beds[bedId];
  return (
    hasSamePatientEpisodeIdentity(left, right) &&
    (field !== 'clinicalCrib' ||
      hasSamePatientEpisodeIdentity(left?.clinicalCrib, right?.clinicalCrib))
  );
};
