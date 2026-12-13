import { getActiveHospitalId } from '@/constants/activeHospital';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { createContext, useContext, useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { queryKeys } from '@/config/queryClient';
import type {
  ClinicalDocumentCountsByBed,
  UnifiedBedRow,
} from '@/features/census/types/censusTableTypes';
import {
  type BedEpisodeBinding,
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

export const CensusTableHiddenContext = createContext(false);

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
  const hidden = useContext(CensusTableHiddenContext);
  // Keep the observer options stable across edits that leave beds and episodes unchanged.
  const bindingKey = useMemo(
    () => (enabled ? JSON.stringify(buildBedEpisodeBindings(unifiedRows)) : '[]'),
    [enabled, unifiedRows]
  );
  const options = useMemo(() => {
    const bindings: BedEpisodeBinding[] = JSON.parse(bindingKey);
    const episodeKeys = Array.from(new Set(bindings.map(binding => binding.episodeKey))).sort();

    let loading: ReturnType<typeof loadClinicalDocumentUseCases> | undefined;
    return {
      queries: episodeKeys.map(episodeKey => ({
        enabled: !hidden,
        queryKey: [...queryKeys.clinicalDocuments.presence(hospitalId, episodeKey), epoch],
        queryFn: async () => {
          try {
            const { executeCountClinicalDocumentsByEpisodeKeys } = await (loading ??=
              loadClinicalDocumentUseCases().finally(() => {
                loading = undefined;
              }));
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
      })),
      // React Query preserves the previous object when all bed counts are unchanged.
      combine: (results: { data: Record<string, number> | undefined }[]) => {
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
    };
  }, [bindingKey, epoch, hospitalId, hidden]);

  return useQueries(options);
};
