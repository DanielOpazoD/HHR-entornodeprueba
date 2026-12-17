import { requestEgresoLookup } from '../bridge/rayenImportBridge';
import { requestPatientFlowReport } from '../bridge/patientFlowBridge';
import { requestStatisticalDischargeEvidence } from '../bridge/statisticalDischargeEvidenceBridge';
import {
  RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
  requestRayenExtensionHealth,
} from '../bridge/extensionHealthBridge';
import { isRayenHealthFresh } from './useRayenExtensionHealth';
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
  counters: EvidenceCounters,
  // A matched bundle already checked both connections at capture close. This only avoids
  // a passive ping. The extension still authorizes each report for the exact episode.
  captureCompletedAt = ''
) => {
  let checkedAt = captureCompletedAt;
  let probe: Promise<string | undefined> | undefined;
  const readExtensionHealth = async () => {
    // Evidence reads are blocking sync work, not a passive status check. Share both attempts
    // across callers, but never interpret a missing/failed handshake as a missing capability.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      counters.requests += 1;
      try {
        const health = await requestRayenExtensionHealth(RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS);
        if (isRayenTimeoutMessage(health.error)) counters.timeouts += 1;
        if (health.report && !health.error) {
          checkedAt = health.report.checkedAt;
          return;
        }
      } catch (error) {
        if (isRayenTimeoutMessage(error)) counters.timeouts += 1;
      }
    }
    return 'La extensión Eloísa todavía no respondió a la comprobación tras dos intentos. Vuelve a sincronizar.';
  };

  const cachedReport = (read: (id: string) => ReturnType<typeof requestPatientFlowReport>) =>
    createPatientFlowRequestCache(
      async id => {
        if (!isRayenHealthFresh(checkedAt)) {
          probe ??= readExtensionHealth().finally(() => {
            probe = undefined;
          });
          const error = await probe;
          if (error) return { base64: '', error };
        }
        counters.requests += 1;
        const result = await read(id);
        if (isRayenTimeoutMessage(result.error)) counters.timeouts += 1;
        return result;
      },
      {
        onHit: () => {
          counters.cacheHits += 1;
        },
      }
    );

  const fetchStatisticalDischarge = cachedReport(requestStatisticalDischargeEvidence);
  const fetchPatientFlowReport = cachedReport(async id => {
    const first = await requestPatientFlowReport(id, isHistoricalDay ? 15_000 : 30_000);
    if (!isRayenTimeoutMessage(first.error)) return first;
    // Only flow reports retry a timeout, once for the same episode.
    counters.timeouts += 1;
    counters.requests += 1;
    return requestPatientFlowReport(id, 30_000);
  });

  // Scope confirmed administrative discharges to this capture. Keep passport spelling intact.
  const confirmed = new Map<string, EgresoLookupResult>();
  const lookupEgresos = async (requested: Parameters<typeof requestEgresoLookup>[0]) => {
    const missing = new Map<string, (typeof requested)[number]>();
    const keys = requested.map(target => {
      const key =
        typeof target === 'string'
          ? JSON.stringify(target)
          : JSON.stringify([
              target.documentType,
              target.run,
              target.encounterId,
              target.dischargeDay,
            ]);
      if (!confirmed.has(key)) missing.set(key, target);
      return key;
    });
    counters.cacheHits += requested.length - missing.size;
    const targets = [...missing];
    const results = new Map<string, EgresoLookupResult>();
    // Gestión de Camas reads each target serially (RUN and maternal RUN). A month's
    // population cannot share one 30-second bridge deadline. Bound each request and
    // parallelism, preserving a slot per identity even when one request is incomplete.
    // Share short lists across the same two workers instead of serializing up to four lookups.
    const batchSize = Math.min(4, Math.ceil(targets.length / 2));
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(2, targets.length) }, async () => {
        while (cursor < targets.length) {
          const start = cursor;
          cursor += batchSize;
          const batch = targets.slice(start, start + batchSize);
          counters.requests += 1;
          const response = await requestEgresoLookup(batch.map(([, target]) => target)).catch(
            () => []
          );
          batch.forEach(([key, target], index) => {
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
            results.set(
              key,
              matches
                ? result
                : { run, encounterId, error: 'La consulta de este egreso quedó pendiente.' }
            );
            if (
              matches &&
              !result.error &&
              result.encounterId &&
              result.egreso?.hasAdministrativeDischarge === true
            ) {
              confirmed.set(key, result);
            }
          });
        }
      })
    );
    return keys.map(key => results.get(key) ?? confirmed.get(key)!);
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
