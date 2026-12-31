import type { ClinicalFillDeps } from '../contracts/clinicalFillContracts';
import { needsClinicalRead } from '../contracts/clinicalReadSelection';
import type { ClinicalFillCandidate } from './clinicalFillCandidates';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { previousCensusIsoDay } from '@/domain/evaluationScales/importedCudyr';
import type { ClinicalCudyrSource } from './clinicalCudyrPreflight';
import type {
  ArchiveCudyrHistoryRequest,
  CudyrSourceEvaluation,
} from '@/types/domain/cudyrHistory';

/** Include today's active movements: a patient can leave the bed while the source is read. */
export const collectCudyrCaptureEpisodes = (record: DailyRecord): string[] => {
  const episodes = Object.values(record.beds).flatMap(patient => [
    patient?.clinicalEpisodeId,
    patient?.clinicalCrib?.clinicalEpisodeId,
  ]);
  for (const movement of [
    ...(record.discharges ?? []),
    ...(record.transfers ?? []),
    ...(record.cma ?? []),
  ]) {
    if (!movement.deletedAt)
      episodes.push(movement.clinicalEpisodeId || movement.originalData?.clinicalEpisodeId);
  }
  return [...new Set(episodes.filter((id): id is string => Boolean(id)))];
};

export function planCudyrReads(
  record: DailyRecord,
  eligible: readonly ClinicalFillCandidate[],
  deps: Pick<
    ClinicalFillDeps,
    | 'pendingReads'
    | 'archiveCudyrCapture'
    | 'historicalCudyrEpisodeIds'
    | 'allowedClinicalEpisodeIds'
    | 'conformeCudyrDates'
  >
) {
  const previousDate = previousCensusIsoDay(record.date);
  const currentConforme = Boolean(deps.conformeCudyrDates?.has(record.date));
  const previousConforme = Boolean(deps.conformeCudyrDates?.has(previousDate));
  if (currentConforme && previousConforme) {
    return {
      captureEpisodes: [],
      cudyrEpisodeIds: [],
      historicalCudyrEpisodeIds: [],
      recoveryEpisodeIds: [],
      historicalOnlyCount: 0,
      needsRead: false,
    };
  }
  const requested = (id: string) => needsClinicalRead(deps.pendingReads, id, 'cudyr');
  const cudyrEpisodeIds = currentConforme
    ? []
    : eligible.flatMap(({ patient }) =>
        patient.clinicalEpisodeId && requested(patient.clinicalEpisodeId)
          ? [patient.clinicalEpisodeId]
          : []
      );
  const eligibleEpisodeIds = new Set(eligible.map(({ patient }) => patient.clinicalEpisodeId));
  const bedEpisodeIds = new Set(
    Object.values(record.beds).flatMap(patient => [
      patient.clinicalEpisodeId,
      patient.clinicalCrib?.clinicalEpisodeId,
    ])
  );
  const allSafeRecoveryEpisodes = (
    deps.historicalCudyrEpisodeIds ??
    (deps.allowedClinicalEpisodeIds
      ? eligible.flatMap(({ patient }) =>
          patient.clinicalEpisodeId ? [patient.clinicalEpisodeId] : []
        )
      : collectCudyrCaptureEpisodes(record))
  ).filter(id => requested(id) && (eligibleEpisodeIds.has(id) || !bedEpisodeIds.has(id)));

  // Episodes authorized for D-1 historical updates (empty when D-1 is already conforme).
  const historicalCudyrEpisodeIds = previousConforme ? [] : allSafeRecoveryEpisodes;
  // Episodes authorized for documentary recovery (covers overdue D when D-1 is conforme,
  // and D-1 when D is conforme; createDailyCudyrRecoveryReader enforces per-day conformance).
  const recoveryEpisodeIds = allSafeRecoveryEpisodes;
  // Permanent capture receipts: archive the full census when D is mutable, or the pending
  // D-1 episodes when D is conforme and D-1 still needs post-cutoff archival evidence.
  const archiveEpisodes = deps.archiveCudyrCapture
    ? currentConforme
      ? historicalCudyrEpisodeIds
      : collectCudyrCaptureEpisodes(record)
    : undefined;
  // Only an explicit retry within the same run can prove CUDYR is already complete.
  // A full run still archives the entire census, including active discharges and cribs.
  const needsCudyr =
    cudyrEpisodeIds.length > 0 ||
    historicalCudyrEpisodeIds.length > 0 ||
    recoveryEpisodeIds.length > 0;
  const captureEpisodes =
    deps.pendingReads && eligible.length > 0 && !needsCudyr ? [] : (archiveEpisodes ?? []);
  const historicalOnlyCount = new Set(
    historicalCudyrEpisodeIds.filter(id => !eligibleEpisodeIds.has(id))
  ).size;
  return {
    captureEpisodes,
    cudyrEpisodeIds,
    historicalCudyrEpisodeIds,
    recoveryEpisodeIds,
    historicalOnlyCount,
    needsRead: needsCudyr || captureEpisodes.length > 0,
  };
}

export const buildCudyrCaptureParts = ({
  authorityDate,
  runId,
  captureId,
  observedAt,
  clinicalEpisodeId,
  source,
  recoveredPlacements,
}: {
  authorityDate: string;
  runId: string;
  captureId: string;
  observedAt: string;
  clinicalEpisodeId: string;
  source: ClinicalCudyrSource;
  recoveredPlacements?: import('@/types/domain/cudyrPlacement').CudyrSourcePlacement[];
}): ArchiveCudyrHistoryRequest[] => {
  const row = source.map.get(clinicalEpisodeId);
  const official = source.historyAvailable && row?.source === 'gestion_camas';
  const entries = official ? (row.observations ?? row.history ?? []) : [];
  if (entries.length > 256)
    throw new Error('El historial CUDYR excede el límite por episodio; requiere revisión.');
  // The boundary validator will reject missing source IDs or malformed source values. Never
  // fabricate an evaluation ID or silently drop an invalid row to report an empty capture.
  const evaluations: CudyrSourceEvaluation[] = entries.map(({ id, ...entry }) => ({
    ...entry,
    sourceEvaluationId: id ?? '',
    clinicalEpisodeId,
    source: 'gestion_camas',
  }));
  const nativePlacements = official ? row.sourcePlacements || [] : [];
  const recovered = recoveredPlacements || [];
  if (nativePlacements.length > 32 || recovered.length > 32)
    throw new Error('El historial de camas excede el límite de captura.');
  // Native assignments and PDF rows can describe the same movement while carrying
  // different provenance/closure evidence. Keep both without counting their combined
  // length against a single receipt, or discarding one source's evidence.
  const separateRecovery = nativePlacements.length + recovered.length > 32;
  const placements = separateRecovery ? nativePlacements : [...nativePlacements, ...recovered];
  const totalParts = Math.max(1, Math.ceil(evaluations.length / 32));
  const status = !source.historyAvailable
    ? 'unavailable'
    : source.observedEpisodeIds?.includes(clinicalEpisodeId)
      ? 'observed'
      : 'not_observed';
  const parts: ArchiveCudyrHistoryRequest[] = Array.from({ length: totalParts }, (_, part) => ({
    schemaVersion: 1,
    authorityDate,
    runId,
    evaluations: evaluations.slice(part * 32, (part + 1) * 32),
    capture: {
      id: captureId,
      clinicalEpisodeId,
      sourceRunId: runId,
      observedAt,
      status,
      metadataStatus:
        source.metadataStatus === 'complete' && row?.metadataComplete !== false
          ? 'complete'
          : 'partial',
      part,
      totalParts,
      totalEvaluations: evaluations.length,
      ...(recoveredPlacements?.length
        ? { sourcePlacements: placements }
        : official && row.sourcePlacements !== undefined
          ? { sourcePlacements: row.sourcePlacements }
          : {}),
    },
  }));
  if (separateRecovery) {
    parts.push({
      schemaVersion: 1,
      authorityDate,
      runId,
      evaluations: [],
      capture: {
        id: crypto.randomUUID(),
        clinicalEpisodeId,
        sourceRunId: runId,
        observedAt,
        // A flow report provides movements, never evidence of an empty CUDYR query.
        status: 'not_observed',
        metadataStatus: 'partial',
        part: 0,
        totalParts: 1,
        totalEvaluations: 0,
        sourcePlacements: recovered,
      },
    });
  }
  return parts;
};
