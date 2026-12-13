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
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { createScopedLogger } from '@/services/utils/loggerScope';

const clinicalDocumentPresenceLogger = createScopedLogger('useClinicalDocumentPresenceByBed');

interface UseClinicalDocumentPresenceByBedParams {
  unifiedRows: UnifiedBedRow[];
  enabled: boolean;
}

export const CensusTableHiddenContext = createContext(false);

const EMPTY_CLINICAL_DOCUMENT_COUNTS: ClinicalDocumentCountsByBed = Object.freeze({});
const PRESENCE_REFRESH_MS = 10 * 60_000;
const loadDocumentStore = createCachedRuntimeLoader(
  () => import('@/services/repositories/clinicalDocumentStore')
);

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

    return {
      queries: episodeKeys.map(episodeKey => ({
        enabled: !hidden,
        queryKey: [...queryKeys.clinicalDocuments.presence(hospitalId, episodeKey), epoch],
        queryFn: async () => {
          try {
            const { countClinicalDocuments } = await loadDocumentStore();
            return await countClinicalDocuments(episodeKey, hospitalId);
          } catch {
            const message = 'No se pudo consultar el conteo de documentos clínicos.';
            clinicalDocumentPresenceLogger.warn(message);
            throw new Error(message);
          }
        },
        staleTime: PRESENCE_REFRESH_MS,
        refetchInterval: PRESENCE_REFRESH_MS,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
        retry: false,
      })),
      // React Query preserves the previous object when all bed counts are unchanged.
      combine: (results: { data: number | undefined }[]) => {
        if (!results.length) return EMPTY_CLINICAL_DOCUMENT_COUNTS;
        const counts: Record<string, number> = {};
        results.forEach(({ data }, index) => {
          const key = episodeKeys[index];
          if (key && data !== undefined) counts[key] = data;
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
