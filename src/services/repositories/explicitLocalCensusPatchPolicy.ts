import type { DailyRecord } from '@/types/domain/dailyRecord';

import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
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

  const remoteDocumentKey = documentIdentityKey(remotePatient.rut, remotePatient.documentType);
  const localDocumentKey = documentIdentityKey(localPatient.rut, localPatient.documentType);
  if (remoteDocumentKey || localDocumentKey) {
    if (!remoteDocumentKey || !localDocumentKey || remoteDocumentKey !== localDocumentKey) {
      return false;
    }
    const remoteAnchor = normalizeEpisodeScalar(
      remotePatient.firstSeenDate || remotePatient.admissionDate
    );
    const localAnchor = normalizeEpisodeScalar(
      localPatient.firstSeenDate || localPatient.admissionDate
    );
    if (!remoteAnchor || !localAnchor || remoteAnchor !== localAnchor) {
      return false;
    }
    const remoteTime = normalizeEpisodeScalar(remotePatient.admissionTime);
    const localTime = normalizeEpisodeScalar(localPatient.admissionTime);
    return !remoteTime && !localTime ? true : remoteTime === localTime;
  }

  const remoteName = normalizeEpisodeScalar(remotePatient.patientName);
  const localName = normalizeEpisodeScalar(localPatient.patientName);
  const remoteAnchor = normalizeEpisodeScalar(
    remotePatient.firstSeenDate || remotePatient.admissionDate
  );
  const localAnchor = normalizeEpisodeScalar(
    localPatient.firstSeenDate || localPatient.admissionDate
  );
  return Boolean(
    normalizeEpisodeScalar(remotePatient.admissionTime) ===
      normalizeEpisodeScalar(localPatient.admissionTime) &&
    remoteName &&
    localName &&
    remoteName === localName &&
    remoteAnchor &&
    remoteAnchor === localAnchor
  );
};
