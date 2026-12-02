import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@/config/queryClient';
import type {
  ClinicalDocumentCountsByBed,
  UnifiedBedRow,
} from '@/features/census/types/censusTableTypes';
import {
  projectClinicalDocumentPresence,
  buildBedEpisodeBindings,
  countActiveClinicalDocumentsByBed,
} from '@/features/census/controllers/clinicalDocumentPresenceController';
import { resolveApplicationOutcomeMessage } from '@/shared/contracts/applicationOutcomeMessage';
import { clinicalDocumentPresenceLogger } from '@/features/census/hooks/censusHookLoggers';

interface UseClinicalDocumentPresenceByBedParams {
  unifiedRows: UnifiedBedRow[];
  currentDateString: string;
  enabled: boolean;
}

const EMPTY_CLINICAL_DOCUMENT_COUNTS: ClinicalDocumentCountsByBed = Object.freeze({});

// The module runtime caches successful imports. Do not retain a rejected promise here:
// a later poll must be able to retry a transient chunk/network failure.
const loadClinicalDocumentUseCases = () =>
  import('@/application/clinical-documents/clinicalDocumentUseCases');

export const useClinicalDocumentPresenceByBed = ({
  unifiedRows,
  currentDateString,
  enabled,
}: UseClinicalDocumentPresenceByBedParams): ClinicalDocumentCountsByBed => {
  const bindings = useMemo(() => buildBedEpisodeBindings(unifiedRows), [unifiedRows]);
  const episodeKeys = useMemo(
    () =>
      Array.from(
        new Set(
          bindings.flatMap(binding =>
            binding.episodeKeys?.length ? binding.episodeKeys : [binding.episodeKey]
          )
        )
      ).sort(),
    [bindings]
  );

  const query = useQuery({
    queryKey: [...queryKeys.clinicalDocuments.presence, currentDateString, ...episodeKeys],
    enabled: enabled && episodeKeys.length > 0,
    queryFn: async () => {
      try {
        const { executeListClinicalDocumentsByEpisodeKeys } = await loadClinicalDocumentUseCases();
        const outcome = await executeListClinicalDocumentsByEpisodeKeys(episodeKeys);
        if (outcome.status === 'failed') {
          throw new Error(
            resolveApplicationOutcomeMessage(outcome, 'No se pudo resolver presencia documental.')
          );
        }
        return projectClinicalDocumentPresence(outcome.data);
      } catch (error) {
        clinicalDocumentPresenceLogger.warn(
          'Failed to resolve clinical document presence',
          error instanceof Error ? error.message : 'No se pudo resolver presencia documental.'
        );
        throw error;
      }
    },
    // Each read downloads every clinical document of every patient on the census, so the
    // badges refresh every few minutes rather than every 45 s. A tab return refreshes them
    // only when they are older than 2 minutes. Confirmed creations and deletions refresh
    // the affected episode immediately.
    staleTime: 2 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    retry: false,
  });

  return useMemo(() => {
    if (!enabled || query.data === undefined) {
      return EMPTY_CLINICAL_DOCUMENT_COUNTS;
    }

    return countActiveClinicalDocumentsByBed(bindings, query.data);
  }, [bindings, enabled, query.data]);
};
