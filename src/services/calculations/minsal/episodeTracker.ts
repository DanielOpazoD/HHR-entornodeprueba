export interface EpisodeObservedPatient {
  clinicalEpisodeId?: string;
  patientName?: string;
  rut?: string;
  admissionDate?: string;
  isBlocked?: boolean;
  clinicalCrib?: EpisodeObservedPatient;
}

export interface EpisodeAdmissionTracker {
  observeBed: (bed: EpisodeObservedPatient | undefined, recordDate: string) => void;
  resolveAdmissionDate: (
    patientOrRut?: EpisodeObservedPatient | string,
    fallbackAdmissionDate?: string
  ) => string | undefined;
  resolveEpisodeStartDate: (
    patientOrRut?: EpisodeObservedPatient | string,
    fallbackAdmissionDate?: string
  ) => string | undefined;
  closeEpisode: (patientOrRut?: EpisodeObservedPatient | string) => void;
}

interface EpisodeState {
  rutKey: string;
  firstSeenDate: string;
  admissionDate: string;
  open: boolean;
}

const normalizeDateOnly = (value: unknown): string | undefined => {
  if (!value || typeof value !== 'string') return undefined;
  const datePart = (value.split('T')[0] || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : undefined;
};

const normalizeRutKey = (rut?: string): string =>
  (rut || '')
    .replace(/[.\-\s]/g, '')
    .trim()
    .toUpperCase();

const normalizeEpisodeId = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const isObservedPatient = (value: unknown): value is EpisodeObservedPatient =>
  Boolean(value) && typeof value === 'object';

const resolveRutFromSubject = (subject?: EpisodeObservedPatient | string): string | undefined =>
  isObservedPatient(subject) ? subject.rut : subject;

const resolveFallbackAdmissionDate = (
  subject?: EpisodeObservedPatient | string,
  fallbackAdmissionDate?: string
): string | undefined =>
  normalizeDateOnly(fallbackAdmissionDate) ||
  normalizeDateOnly(isObservedPatient(subject) ? subject.admissionDate : undefined);

const resolveEpisodeStateKey = (subject?: EpisodeObservedPatient | string): string => {
  if (isObservedPatient(subject)) {
    const episodeId = normalizeEpisodeId(subject.clinicalEpisodeId);
    if (episodeId) return `episode:${episodeId}`;
  }

  const rutKey = normalizeRutKey(resolveRutFromSubject(subject));
  return rutKey ? `rut:${rutKey}` : '';
};

const matchesRut = (state: EpisodeState, rutKey: string): boolean => state.rutKey === rutKey;

const hasPatientIdentity = (patient?: EpisodeObservedPatient): patient is EpisodeObservedPatient =>
  Boolean(
    patient &&
    !patient.isBlocked &&
    patient.patientName &&
    patient.patientName.trim() &&
    patient.rut &&
    patient.rut.trim()
  );

const resolveEpisodeAnchorDate = (recordDate: string, admissionDate?: string): string =>
  normalizeDateOnly(recordDate) || normalizeDateOnly(admissionDate) || '';

/**
 * Shared episode registry for census, statistics, and historical backfill.
 *
 * Business rule:
 * - A discharge or transfer closes the current episode for that RUT.
 * - While an episode is open, the first observed census day anchors the episode.
 * - Statistics, traceability, and backfill all read that same anchored day.
 * - A later correction may update the stored admission date on the first day of
 *   the episode, but not the episode boundary itself.
 */
export const createEpisodeAdmissionTracker = (): EpisodeAdmissionTracker => {
  const statesByKey = new Map<string, EpisodeState>();

  const observePatient = (
    patient: EpisodeObservedPatient | undefined,
    recordDate: string
  ): void => {
    if (!hasPatientIdentity(patient)) return;

    const rutKey = normalizeRutKey(patient.rut);
    const stateKey = resolveEpisodeStateKey(patient);
    if (!rutKey || !stateKey) return;

    const nextAdmissionDate = resolveEpisodeAnchorDate(recordDate, patient.admissionDate);
    const currentState = statesByKey.get(stateKey);

    if (!currentState || !currentState.open) {
      statesByKey.set(stateKey, {
        rutKey,
        firstSeenDate: nextAdmissionDate,
        admissionDate: nextAdmissionDate,
        open: true,
      });
    }
  };

  const observeBed = (bed: EpisodeObservedPatient | undefined, recordDate: string): void => {
    if (!bed) return;
    observePatient(bed, recordDate);
    observePatient(bed.clinicalCrib, recordDate);
  };

  const resolveAdmissionDate = (
    subject?: EpisodeObservedPatient | string,
    fallbackAdmissionDate?: string
  ): string | undefined => {
    const stateKey = resolveEpisodeStateKey(subject);
    if (stateKey) {
      const admissionDate = statesByKey.get(stateKey)?.admissionDate;
      if (admissionDate) return admissionDate;
    }

    return resolveFallbackAdmissionDate(subject, fallbackAdmissionDate);
  };

  const resolveEpisodeStartDate = (
    subject?: EpisodeObservedPatient | string,
    fallbackAdmissionDate?: string
  ): string | undefined => {
    const stateKey = resolveEpisodeStateKey(subject);
    if (stateKey) {
      const admissionDate = statesByKey.get(stateKey)?.firstSeenDate;
      if (admissionDate) return admissionDate;
    }

    return resolveFallbackAdmissionDate(subject, fallbackAdmissionDate);
  };

  const closeEpisode = (subject?: EpisodeObservedPatient | string): void => {
    const stateKey = resolveEpisodeStateKey(subject);
    if (stateKey) {
      const existing = statesByKey.get(stateKey);
      if (existing) {
        existing.open = false;
        return;
      }
    }

    const rutKey = normalizeRutKey(resolveRutFromSubject(subject));
    if (!rutKey) return;

    for (const state of statesByKey.values()) {
      if (matchesRut(state, rutKey)) {
        state.open = false;
      }
    }
  };

  return {
    observeBed,
    resolveAdmissionDate,
    resolveEpisodeStartDate,
    closeEpisode,
  };
};
