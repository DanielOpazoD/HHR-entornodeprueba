import {
  matchesCensusCapture,
  type RayenCensusSnapshot,
  type RayenSyncBundle,
} from '../contracts/rayenSnapshot';
import { HISTORICAL_SYNC_UNSUPPORTED_MESSAGE, toIsoReportDate } from './reportDateHelpers';
import { elapsedMilliseconds } from '../domain/rayenSyncPerformance';
import {
  validatePreparedRayenSyncContextAtCompletion,
  type PreparedRayenSyncContext,
} from './rayenSyncTemporalContext';

type EvidencePreparation = { valid: false; error: string } | { valid: true; reportDate: string };

export const createRayenPlanningMetrics = () => {
  let historicalEvidenceMs = 0;
  return {
    reconciliationStartedAt: Date.now(),
    counters: { requests: 0, cacheHits: 0, timeouts: 0 },
    measureEvidence: async <T>(operation: () => Promise<T>): Promise<T> => {
      const startedAt = Date.now();
      try {
        return await operation();
      } finally {
        historicalEvidenceMs += elapsedMilliseconds(startedAt);
      }
    },
    getHistoricalEvidenceMs: () => historicalEvidenceMs,
  };
};

export const prepareRayenSnapshotEvidence = (
  context: PreparedRayenSyncContext,
  snapshot: RayenCensusSnapshot,
  bundle: RayenSyncBundle
): EvidencePreparation => {
  const temporalValidation = validatePreparedRayenSyncContextAtCompletion(context);
  if (!temporalValidation.valid) {
    return {
      valid: false,
      error:
        temporalValidation.reason === 'clinical_day_changed'
          ? 'El turno de enfermería cambió durante la captura. Vuelve a sincronizar para usar un único corte temporal.'
          : temporalValidation.completedTarget.kind === 'historical'
            ? HISTORICAL_SYNC_UNSUPPORTED_MESSAGE
            : 'Selecciona una fecha de censo válida para el día actual.',
    };
  }
  return matchesCensusCapture(snapshot, bundle, context.range)
    ? {
        valid: true,
        reportDate: toIsoReportDate(context.record),
      }
    : {
        valid: false,
        error:
          'La evidencia de Ficha Médico y Gestión de Camas no corresponde al mismo censo. Vuelve a sincronizar.',
      };
};
