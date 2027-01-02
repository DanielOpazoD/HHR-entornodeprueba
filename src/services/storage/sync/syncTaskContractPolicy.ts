import { resolvePatientEpisodeKey } from '@/domain/clinical-episode/clinicalEpisode';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { SyncTaskContract } from '@/services/storage/syncQueueTypes';
import { buildSyncMutationIdentity } from '@/services/storage/sync/syncMutationIdentity';

const normalizeText = (value: unknown): string => String(value || '').trim();

const hasActivePatientIdentity = (patient: PatientData | undefined): patient is PatientData =>
  Boolean(
    patient &&
    !patient.isBlocked &&
    (normalizeText(patient.rut) ||
      normalizeText(patient.patientName) ||
      normalizeText(patient.admissionDate))
  );

const collectPatientEpisodeKeys = (patient: PatientData | undefined): string[] => {
  if (!hasActivePatientIdentity(patient)) {
    return [];
  }

  const keys = [resolvePatientEpisodeKey(patient)];

  if (patient.clinicalCrib) {
    keys.push(...collectPatientEpisodeKeys(patient.clinicalCrib));
  }

  return keys;
};

export const resolveOptionalBaseRevision = (value: unknown): number | undefined => {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value.trim())))
    return undefined;
  const revision = Number(value);
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
};

export const resolveRecordBaseRevision = (record: DailyRecord): number | undefined =>
  resolveOptionalBaseRevision((record as { meta?: { revision?: unknown } }).meta?.revision);

export const buildDailyRecordSyncContract = (
  record: DailyRecord,
  baseContract: SyncTaskContract = {}
): SyncTaskContract => {
  const mutationIdentity = buildSyncMutationIdentity();
  const baseContractWithoutRevision = { ...baseContract };
  delete baseContractWithoutRevision.baseRevision;
  const baseRevision =
    resolveOptionalBaseRevision(baseContract.baseRevision) ?? resolveRecordBaseRevision(record);
  const clinicalEpisodeKeys = Array.from(
    new Set([
      ...(baseContract.clinicalEpisodeKeys || []),
      ...Object.values(record.beds || {}).flatMap(collectPatientEpisodeKeys),
    ])
  ).filter(Boolean);

  return {
    ...baseContractWithoutRevision,
    expectedVersion: baseContract.expectedVersion ?? record.lastUpdated,
    ...(baseRevision !== undefined ? { baseRevision } : {}),
    recordRevision: record.lastUpdated,
    clinicalEpisodeKeys,
    changedPaths: baseContract.changedPaths?.length ? baseContract.changedPaths : undefined,
    mutationId: baseContract.mutationId || mutationIdentity.mutationId,
    clientId: baseContract.clientId || mutationIdentity.clientId,
    tabId: baseContract.tabId || mutationIdentity.tabId,
  };
};
