import { requestEgresoLookup } from '../bridge/rayenImportBridge';
import { requestPatientFlowReport } from '../bridge/patientFlowBridge';
import { requestStatisticalDischargeEvidence } from '../bridge/statisticalDischargeEvidenceBridge';
import {
  RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
  type RayenExtensionHealthCheck,
  requestRayenExtensionHealth,
} from '../bridge/extensionHealthBridge';
import { createPatientFlowRequestCache } from '../domain/patientFlowRequestCache';
import { isRayenTimeoutMessage } from '../domain/rayenSyncPerformance';
import { hasNonRutLetter, isSameForeignDocument, normalizeRut } from '@/utils/rutUtils';
import type { EgresoLookupResult } from '../contracts/egresoLookup';

interface EvidenceCounters {
  requests: number;
  cacheHits: number;
  timeouts: number;
}

export const createRayenSnapshotEvidenceClient = (
  isHistoricalDay: boolean,
  counters: EvidenceCounters
) => {
  const readExtensionHealth = async (): Promise<RayenExtensionHealthCheck> => {
    // Evidence reads are blocking sync work, not a passive status check. Share both attempts
    // across callers, but never interpret a missing/failed handshake as a missing capability.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      counters.requests += 1;
      try {
        const health = await requestRayenExtensionHealth(RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS);
        if (isRayenTimeoutMessage(health.error)) counters.timeouts += 1;
        if (health.report && !health.error) return health;
      } catch (error) {
        if (isRayenTimeoutMessage(error)) counters.timeouts += 1;
      }
    }
    return {
      report: null,
      error:
        'La extensión Eloísa todavía no respondió a la comprobación tras dos intentos. Vuelve a sincronizar.',
    };
  };

  let extensionHealth: ReturnType<typeof requestRayenExtensionHealth> | null = null;
  const getExtensionHealth = () => {
    if (!extensionHealth) {
      extensionHealth = readExtensionHealth().then(health => {
        // Keep the verified report for this run; a later stage may retry a failed handshake.
        if (!health.report) extensionHealth = null;
        return health;
      });
    }
    return extensionHealth;
  };

  const fetchPatientFlowReport = createPatientFlowRequestCache(
    async encId => {
      const health = await getExtensionHealth();
      if (!health.report) return { base64: '', error: health.error };
      const read = async (timeoutMs: number) => {
        counters.requests += 1;
        const result = await requestPatientFlowReport(encId, timeoutMs);
        if (isRayenTimeoutMessage(result.error)) counters.timeouts += 1;
        return result;
      };
      const first = await read(isHistoricalDay ? 15_000 : 30_000);
      // Coalesced by the run-scoped cache. Retry only a timeout, once, for the same episode.
      return isRayenTimeoutMessage(first.error) ? read(30_000) : first;
    },
    {
      onHit: () => {
        counters.cacheHits += 1;
      },
    }
  );

  const fetchStatisticalDischarge = createPatientFlowRequestCache(
    async (encId: string) => {
      const health = await getExtensionHealth();
      if (!health.report) return { base64: '', error: health.error };
      counters.requests += 1;
      const result = await requestStatisticalDischargeEvidence(encId);
      if (isRayenTimeoutMessage(result.error)) counters.timeouts += 1;
      return result;
    },
    {
      onHit: () => {
        counters.cacheHits += 1;
      },
    }
  );

  const lookupEgresos = async (targets: Parameters<typeof requestEgresoLookup>[0]) => {
    if (targets.length === 0) return [];
    // Gestión de Camas reads each target serially (RUN and maternal RUN). A month's
    // population cannot share one 30-second bridge deadline. Bound each request and
    // parallelism, preserving a slot per identity even when one request is incomplete.
    // Share short lists across the same two workers instead of serializing up to four lookups.
    const batchSize = Math.min(4, Math.ceil(targets.length / 2));
    const results = new Array<EgresoLookupResult>(targets.length);
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(2, Math.ceil(targets.length / batchSize)) }, async () => {
        while (cursor < targets.length) {
          const start = cursor;
          cursor += batchSize;
          const batch = targets.slice(start, start + batchSize);
          counters.requests += 1;
          const response = await requestEgresoLookup(batch).catch(() => []);
          batch.forEach((target, index) => {
            const run = typeof target === 'string' ? target : target.run;
            const encounterId = typeof target === 'string' ? '' : target.encounterId;
            const isPassport = typeof target !== 'string' && target.documentType === 'Pasaporte';
            const result = response[index];
            const documentMatches = isPassport
              ? isSameForeignDocument(result?.run, run) ||
                (Boolean(encounterId) &&
                  !hasNonRutLetter(result?.run ?? '') &&
                  normalizeRut(result?.run) === normalizeRut(run))
              : normalizeRut(result?.run) === normalizeRut(run);
            const matches =
              result && documentMatches && (!encounterId || result.encounterId === encounterId);
            results[start + index] = matches
              ? result
              : { run, encounterId, error: 'La consulta de este egreso quedó pendiente.' };
          });
        }
      })
    );
    return results;
  };

  const lookupHospitalizations = async (patientRun: string) => {
    const { requestRayenHospitalizationEpisodes } =
      await import('../bridge/hospitalizationReportsBridge');
    counters.requests += 1;
    return requestRayenHospitalizationEpisodes({ patientRun }, 30_000);
  };
  return {
    fetchPatientFlowReport,
    fetchStatisticalDischarge,
    lookupEgresos,
    lookupHospitalizations,
  };
};
