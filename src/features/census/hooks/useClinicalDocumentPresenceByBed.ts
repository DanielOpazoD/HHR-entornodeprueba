import { getActiveHospitalId } from '@/constants/activeHospital';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { queryKeys } from '@/config/queryClient';
import type {
  ClinicalDocumentCountsByBed,
  UnifiedBedRow,
} from '@/features/census/types/censusTableTypes';
import {
  buildBedEpisodeBindings,
  mapClinicalDocumentCountsToBeds,
} from '@/features/census/controllers/clinicalDocumentPresenceController';
import { resolveApplicationOutcomeMessage } from '@/shared/contracts/applicationOutcomeMessage';
import { createScopedLogger } from '@/services/utils/loggerScope';

const clinicalDocumentPresenceLogger = createScopedLogger('useClinicalDocumentPresenceByBed');

interface UseClinicalDocumentPresenceByBedParams {
  unifiedRows: UnifiedBedRow[];
  enabled: boolean;
}

const EMPTY_CLINICAL_DOCUMENT_COUNTS: ClinicalDocumentCountsByBed = Object.freeze({});
const CLINICAL_DOCUMENT_PRESENCE_STALE_MS = 10 * 60 * 1000;
const CLINICAL_DOCUMENT_PRESENCE_REFETCH_MS = 10 * 60 * 1000;

// The module runtime caches successful imports. Do not retain a rejected promise here:
// a later poll must be able to retry a transient chunk/network failure.
const loadClinicalDocumentUseCases = () =>
  import('@/application/clinical-documents/clinicalDocumentUseCases');

export const useClinicalDocumentPresenceByBed = ({
  unifiedRows,
  enabled,
}: UseClinicalDocumentPresenceByBedParams): ClinicalDocumentCountsByBed => {
  const hospitalId = getActiveHospitalId();
  const epoch = useSessionEpoch();
  const bindings = useMemo(() => buildBedEpisodeBindings(unifiedRows), [unifiedRows]);
  const episodeKeys = useMemo(
    () => Array.from(new Set(bindings.map(binding => binding.episodeKey))).sort(),
    [bindings]
  );

  // One independent cached query per episodeKey so changing 1 bed triggers only 1
  // Firestore count() RPC while the remaining beds stay warm for 10 minutes.
  // Confirmed document creations/deletions reconcile the affected episode immediately.
  return useQueries({
    queries: enabled
      ? episodeKeys.map(episodeKey => ({
          queryKey: [...queryKeys.clinicalDocuments.presence(hospitalId, episodeKey), epoch],
          enabled,
          queryFn: async () => {
            try {
              const { executeCountClinicalDocumentsByEpisodeKeys } =
                await loadClinicalDocumentUseCases();
              const outcome = await executeCountClinicalDocumentsByEpisodeKeys(
                [episodeKey],
                hospitalId
              );
              if (outcome.status === 'failed') {
                throw new Error(
                  resolveApplicationOutcomeMessage(
                    outcome,
                    'No se pudo resolver presencia documental.'
                  )
                );
              }
              return outcome.data;
            } catch (error) {
              clinicalDocumentPresenceLogger.warn(
                'Failed to resolve clinical document presence',
                error instanceof Error ? error.message : 'No se pudo resolver presencia documental.'
              );
              throw error;
            }
          },
          staleTime: CLINICAL_DOCUMENT_PRESENCE_STALE_MS,
          refetchInterval: CLINICAL_DOCUMENT_PRESENCE_REFETCH_MS,
          refetchOnWindowFocus: true,
          refetchOnReconnect: true,
          retry: false,
        }))
      : [],
    // React Query preserves the previous object when all bed counts are unchanged.
    combine: results => {
      if (!results.length) return EMPTY_CLINICAL_DOCUMENT_COUNTS;
      const counts: Record<string, number> = {};
      results.forEach(({ data }, index) => {
        const key = episodeKeys[index];
        if (key && data !== undefined) counts[key] = data[key] ?? 0;
      });
      return mapClinicalDocumentCountsToBeds(
        bindings.filter(({ episodeKey }) => Object.hasOwn(counts, episodeKey)),
        counts
      );
    },
  });
};
