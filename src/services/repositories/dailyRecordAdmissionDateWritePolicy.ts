import type { DailyRecord } from '@/types/domain/dailyRecord';
import { collectIdentifiedPatients } from './dailyRecordClinicalDomainService';
import {
  AdmissionDatePolicyViolationError,
  type AdmissionDatePersistenceViolation,
  resolveAdmissionDateViolation,
} from '@/domain/clinical-episode/admissionDatePolicy';
import { normalizeDateOnly } from '@/utils/clinicalDayUtils';
import { hasSamePatientEpisodeIdentity } from '@/domain/clinical-episode/patientEpisodeIdentityPolicy';

type RecordPatientEntry = ReturnType<typeof collectIdentifiedPatients>[number];

const isChangedPathRelatedToEntry = (entryPath: string, changedPath: string): boolean => {
  if (changedPath === entryPath || entryPath.startsWith(`${changedPath}.`)) return true;
  if (!changedPath.startsWith(`${entryPath}.`)) return false;
  return !/^beds\.[^.]+$/.test(entryPath) || !changedPath.startsWith(`${entryPath}.clinicalCrib`);
};

const resolvePreviousEntry = (
  entry: RecordPatientEntry,
  previousEntries: RecordPatientEntry[]
): RecordPatientEntry | undefined => {
  // A bed is a location, not an episode: its former occupant must not become the
  // admission-date baseline when a reviewed move or replacement fills that bed.
  const matches = previousEntries.filter(previous =>
    hasSamePatientEpisodeIdentity(previous.patient, entry.patient)
  );
  return (
    matches.find(previous => previous.path === entry.path) ??
    (matches.length === 1 ? matches[0] : undefined)
  );
};

export const assertAdmissionDatePersistencePolicy = (
  date: string,
  nextRecord: DailyRecord,
  previousRecord?: DailyRecord | null,
  { changedPaths }: { changedPaths?: string[] } = {}
): void => {
  const recordDay = normalizeDateOnly(date) ?? '';
  const previous = previousRecord ? collectIdentifiedPatients(previousRecord) : [];
  const violations: AdmissionDatePersistenceViolation[] = [];
  const mutations: AdmissionDatePersistenceViolation[] = [];

  for (const entry of collectIdentifiedPatients(nextRecord)) {
    if (
      changedPaths?.length &&
      !changedPaths.some(key => isChangedPathRelatedToEntry(entry.path, key))
    )
      continue;
    const current = resolvePreviousEntry(entry, previous)?.patient;
    const violation = resolveAdmissionDateViolation(recordDay, entry, current);
    if (!violation) continue;
    if (violation.firstSeenDate === recordDay) violations.push(violation);
    else mutations.push(violation);
  }

  // Preserve the first error shown to the user, even on mixed writes.
  violations.push(...mutations);
  const [first] = violations;
  if (first)
    throw new AdmissionDatePolicyViolationError(
      `${first.message} (${first.patientName} · ${first.rut})`,
      violations
    );
};
