import { clinicalValuesEqual } from './clinicalIncrementalSync';
import type { ImportedCudyr } from '@/types/domain/evaluationScores';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ClinicalFillPatchOperation } from '../contracts/clinicalFillContracts';
import { isAdministrativeCudyrAdjustment } from '@/domain/evaluationScales/importedCudyr';
import {
  assertDocumentaryCudyrTarget,
  CUDYR_DOCUMENTARY_SOURCE,
  hasAcceptedCudyr,
} from '@/features/rayen-import/domain/documentaryCudyr';

interface LocatedHistoricalCudyrTarget {
  bedId: string;
  clinicalCrib?: true;
  patient: DailyRecord['beds'][string];
}

// One index per authoritative revision. Duplicates across beds or cribs are ambiguous.
export const indexHistoricalCudyrTargets = (record: DailyRecord) => {
  const targets = new Map<string, LocatedHistoricalCudyrTarget | null>();
  const add = (target: LocatedHistoricalCudyrTarget) => {
    const episode = String(target.patient?.clinicalEpisodeId || '');
    if (episode) targets.set(episode, targets.has(episode) ? null : target);
  };
  for (const [bedId, patient] of Object.entries(record.beds)) {
    add({ bedId, patient });
    if (patient?.clinicalCrib) add({ bedId, patient: patient.clinicalCrib, clinicalCrib: true });
  }
  return targets;
};

const sameCudyr = (current: ImportedCudyr | undefined, cudyr: ImportedCudyr): boolean =>
  Boolean(
    current &&
    current.recordedDate === cudyr.recordedDate &&
    current.recordedAt === cudyr.recordedAt &&
    current.category === cudyr.category &&
    current.author === cudyr.author &&
    current.authorRole === cudyr.authorRole &&
    current.dependencyScore === cudyr.dependencyScore &&
    current.riskScore === cudyr.riskScore &&
    current.source === cudyr.source &&
    clinicalValuesEqual(current.items ?? [], cudyr.items ?? []) &&
    clinicalValuesEqual(current.history ?? [], cudyr.history ?? [])
  );

/**
 * Builds the narrow historical CUDYR delta accepted by the backend authority.
 * The server merges it into its current score object so a normalized client read cannot erase or
 * appear to modify adjacent scales such as Braden or Downton.
 */
export const resolveHistoricalCudyrBatchOperation = (
  record: DailyRecord,
  clinicalEpisodeId: string,
  cudyr: ImportedCudyr,
  targets = indexHistoricalCudyrTargets(record)
): {
  matched: boolean;
  operation: ClinicalFillPatchOperation | null;
  administrativeOverridePreserved?: boolean;
} => {
  const target = targets.get(clinicalEpisodeId);
  if (!target) return { matched: false, operation: null };
  const current = target.patient.evaluationScores?.cudyr;
  if (
    current?.source === CUDYR_DOCUMENTARY_SOURCE ||
    (cudyr.source === CUDYR_DOCUMENTARY_SOURCE && hasAcceptedCudyr(target.patient))
  )
    return {
      matched: true,
      operation: null,
      ...(isAdministrativeCudyrAdjustment(current)
        ? { administrativeOverridePreserved: true }
        : {}),
    };
  assertDocumentaryCudyrTarget(record, target.patient, cudyr);
  if (sameCudyr(current, cudyr)) {
    return { matched: true, operation: null };
  }
  if (isAdministrativeCudyrAdjustment(current)) {
    return { matched: true, operation: null, administrativeOverridePreserved: true };
  }
  const prefix = `beds.${target.bedId}${target.clinicalCrib ? '.clinicalCrib' : ''}`;
  const patch = {
    [`${prefix}.evaluationScores`]: { cudyr },
  } as DailyRecordPatch;
  return {
    matched: true,
    operation: {
      patch,
      target: {
        censusDate: record.date,
        bedId: target.bedId,
        clinicalEpisodeId,
        ...(target.clinicalCrib ? { clinicalCrib: true } : {}),
      },
      clinicalFieldCount: 1,
    },
  };
};
