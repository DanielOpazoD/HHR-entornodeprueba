import { resolveRecordBaseRevision } from '@/services/storage/sync/syncTaskContractPolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type {
  ClinicalFillBatchEvidence,
  ClinicalFillPatchOperation,
} from '../contracts/clinicalFillContracts';
import {
  RAYEN_CLINICAL_ENRICHMENT_FIELD_CONTRACT_VERSION,
  RAYEN_DOCUMENTARY_CUDYR_FIELD_CONTRACT_VERSION,
  RAYEN_CLINICAL_ENRICHMENT_MAX_BATCH_BYTES,
  RAYEN_CLINICAL_ENRICHMENT_MAX_TARGETS,
  type RayenClinicalCheckpointTarget,
  type RayenClinicalEnrichmentBatchPayload,
  type RayenClinicalEnrichmentTarget,
} from '../bridge/rayenClinicalEnrichmentBatchClient';
import type { PatientEvaluationScores } from '@/types/domain/evaluationScores';
import { CUDYR_DOCUMENTARY_SOURCE } from '@/features/rayen-import/domain/documentaryCudyr';
import { isRayenOwnedClinicalField } from '@/types/domain/rayenClinicalFields';

const serializedBytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

export const clinicalEnrichmentTargetKey = (target: {
  bedId: string;
  clinicalCrib?: true;
}): string => `${target.bedId}|${target.clinicalCrib ? 'crib' : 'patient'}`;

const summarizeClinicalEnrichmentSections = (
  patches: RayenClinicalEnrichmentTarget[],
  checkpoints: RayenClinicalCheckpointTarget[]
): ClinicalFillBatchEvidence => {
  const clinicalKeys = new Set(patches.map(clinicalEnrichmentTargetKey));
  const checkpointKeys = new Set(checkpoints.map(clinicalEnrichmentTargetKey));
  return {
    mode: 'enforced',
    parity: 'unavailable',
    clinicalTargets: clinicalKeys.size,
    checkpointTargets: checkpointKeys.size,
    checkpointOnlyTargets: [...checkpointKeys].filter(key => !clinicalKeys.has(key)).length,
    requestedFields:
      patches.reduce((total, patch) => total + Object.keys(patch.fields).length, 0) +
      checkpoints.length,
  };
};

export const prepareClinicalEnrichmentBatchPayload = ({
  record,
  authorityDate = record.date,
  runId,
  operations,
  mutationId,
}: {
  record: DailyRecord;
  authorityDate?: string;
  runId: string;
  operations: ClinicalFillPatchOperation[];
  mutationId: string;
}): {
  payload: RayenClinicalEnrichmentBatchPayload | null;
  evidence: ClinicalFillBatchEvidence;
} => {
  const patches: RayenClinicalEnrichmentTarget[] = [];
  const checkpoints: RayenClinicalCheckpointTarget[] = [];
  for (const { target, patch, clinicalFieldCount } of operations) {
    const { bedId, clinicalEpisodeId, clinicalCrib } = target;
    const patient = {
      bedId,
      clinicalEpisodeId,
      ...(clinicalCrib ? { clinicalCrib: true as const } : {}),
    };
    const prefix = `beds.${bedId}${clinicalCrib ? '.clinicalCrib' : ''}.`;
    const fields: RayenClinicalEnrichmentTarget['fields'] = {};
    for (const [path, value] of Object.entries(patch)) {
      if (!path.startsWith(prefix)) {
        throw new Error('El lote clínico contiene una ruta fuera del paciente esperado.');
      }
      const field = path.slice(prefix.length);
      if (!isRayenOwnedClinicalField(field)) {
        throw new Error('El lote clínico contiene un campo no autorizado.');
      }
      if (field === 'clinicalSyncCheckpoint')
        checkpoints.push({ ...patient, checkpoint: value ?? null });
      else fields[field] = value ?? null;
    }
    if ((clinicalFieldCount ?? 1) > 0 && Object.keys(fields).length)
      patches.push({ ...patient, fields });
  }
  const hasDocumentaryCudyr = patches.some(target => {
    const cudyr = (target.fields.evaluationScores as PatientEvaluationScores | undefined)?.cudyr;
    return cudyr?.source === CUDYR_DOCUMENTARY_SOURCE || cudyr?.documentaryEvidence;
  });
  const evidence = summarizeClinicalEnrichmentSections(patches, checkpoints);
  const targetCount = evidence.clinicalTargets + evidence.checkpointOnlyTargets;
  const sectionsPayload = { patches, ...(checkpoints.length > 0 ? { checkpoints } : {}) };

  if (
    operations.length === 0 ||
    targetCount === 0 ||
    targetCount > RAYEN_CLINICAL_ENRICHMENT_MAX_TARGETS ||
    serializedBytes(sectionsPayload) > RAYEN_CLINICAL_ENRICHMENT_MAX_BATCH_BYTES
  ) {
    return { payload: null, evidence };
  }

  const revision = resolveRecordBaseRevision(record);
  return {
    payload: {
      date: record.date,
      authorityDate,
      runId,
      mutationId,
      expectedLastUpdated: record.lastUpdated,
      fieldContractVersion: hasDocumentaryCudyr
        ? RAYEN_DOCUMENTARY_CUDYR_FIELD_CONTRACT_VERSION
        : RAYEN_CLINICAL_ENRICHMENT_FIELD_CONTRACT_VERSION,
      ...(revision !== undefined ? { baseRevision: revision } : {}),
      mode: 'enforced',
      ...sectionsPayload,
    },
    evidence,
  };
};
