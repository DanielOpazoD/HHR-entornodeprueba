import type { DailyRecord } from '@/types/domain/dailyRecord';

import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { CLINICAL_AUTHORITY_BED_FIELDS } from '@/services/storage/dailyRecordAuthorityContract';
import { documentIdentityKey } from '@/utils/rutUtils';

// Fuente de verdad: el contrato único de autoridad (compartido con functions).
export const CLINICAL_CENSUS_EDITABLE_FIELDS = CLINICAL_AUTHORITY_BED_FIELDS;

export const EXPLICIT_LOCAL_CENSUS_PATCH_FIELDS: ReadonlySet<string> = new Set(
  CLINICAL_CENSUS_EDITABLE_FIELDS
);

export const PENDING_LOCAL_CENSUS_PATCH_FIELDS: ReadonlySet<string> = new Set(
  CLINICAL_CENSUS_EDITABLE_FIELDS
);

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

  const remoteEpisodeId = normalizeEpisodeScalar(remotePatient.clinicalEpisodeId);
  const localEpisodeId = normalizeEpisodeScalar(localPatient.clinicalEpisodeId);
  if (remoteEpisodeId && localEpisodeId) {
    if (remoteEpisodeId === localEpisodeId) {
      return true;
    }
    if (
      resolveAccreditedClinicalEpisodeId(remotePatient) &&
      resolveAccreditedClinicalEpisodeId(localPatient)
    ) {
      return false;
    }
  }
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
    remoteName &&
    localName &&
    remoteName === localName &&
    remoteAnchor &&
    remoteAnchor === localAnchor
  );
};
