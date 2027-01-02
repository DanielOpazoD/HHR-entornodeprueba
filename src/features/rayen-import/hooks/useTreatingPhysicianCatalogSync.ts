import { useCallback } from 'react';
import { useProfessionalsQuery, useSaveProfessionalsMutation } from '@/hooks/useStaffQuery';
import {
  findProfessionalByRayenIdentity,
  mergeDiscoveredTreatingPhysicians,
  professionalSpecialtyToPatientSpecialty,
} from '@/services/staff/treatingPhysicianCatalog';
import type { ProfessionalCatalogItem } from '@/types/domain/professionals';
import type { RayenCensusSnapshot } from '../contracts/rayenSnapshot';

/** Restores physician display names and adds configured specialties to a planning snapshot. */
export const enrichSnapshotWithTreatingPhysicianSpecialties = (
  snapshot: RayenCensusSnapshot,
  catalog: ProfessionalCatalogItem[]
): RayenCensusSnapshot => {
  if (catalog.length === 0) return snapshot;
  let changed = false;
  const encounters = snapshot.encounters.map(encounter => {
    const entry = findProfessionalByRayenIdentity(
      catalog,
      encounter.treatingPhysicianId,
      encounter.treatingPhysicianName
    );
    const name = encounter.treatingPhysicianName?.trim() || entry?.name.trim();
    const specialty = professionalSpecialtyToPatientSpecialty(entry?.specialty);
    if (
      (!name || name === encounter.treatingPhysicianName) &&
      (!specialty || specialty === encounter.treatingPhysicianSpecialty)
    ) {
      return encounter;
    }
    changed = true;
    return {
      ...encounter,
      treatingPhysicianName: name || encounter.treatingPhysicianName,
      treatingPhysicianSpecialty: specialty || encounter.treatingPhysicianSpecialty,
    };
  });
  return changed ? { ...snapshot, encounters } : snapshot;
};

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
