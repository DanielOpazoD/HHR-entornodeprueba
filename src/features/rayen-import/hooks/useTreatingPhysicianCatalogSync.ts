import { useCallback } from 'react';
import { useProfessionalsQuery, useSaveProfessionalsMutation } from '@/hooks/useStaffQuery';
import { enrichSnapshotWithTreatingPhysicianSpecialties } from '../workflow/enrichTreatingPhysicianSnapshot';
import { mergeDiscoveredTreatingPhysicians } from '@/services/staff/treatingPhysicianCatalog';
import type { RayenCensusSnapshot } from '../contracts/rayenSnapshot';

/** Discovers Rayen physicians and enriches imports with HHR's curated specialty mapping. */
export const useTreatingPhysicianCatalogSync = () => {
  const { data: professionalsCatalog, isSuccess: catalogLoaded } = useProfessionalsQuery();
  const { mutate: saveProfessionals } = useSaveProfessionalsMutation();

  return useCallback(
    (snapshot: RayenCensusSnapshot) => {
      // Changes require the loaded catalog as their base; a failed read never supplies an empty base.
      if (!catalogLoaded || !professionalsCatalog) return { snapshot };
      const merged = mergeDiscoveredTreatingPhysicians(
        professionalsCatalog,
        snapshot.physicians ?? []
      );
      return {
        snapshot: enrichSnapshotWithTreatingPhysicianSpecialties(snapshot, merged.catalog),
        saveDiscoveries: merged.changed
          ? () => saveProfessionals({ next: merged.catalog, base: professionalsCatalog })
          : undefined,
      };
    },
    [catalogLoaded, professionalsCatalog, saveProfessionals]
  );
};
