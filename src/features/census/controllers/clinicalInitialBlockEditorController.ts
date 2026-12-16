import type { PatientData } from '@/types/domain/patient';

import { SPECIALTY_OPTIONS } from '@/constants/clinicalSpecialtyConstants';
import type { ProfessionalCatalogItem } from '@/types/domain/professionals';
import type { PatientRowPatientPatch } from '@/features/census/components/patient-row/patientRowContracts';
import {
  findProfessionalByRayenIdentity,
  professionalCatalogKey,
} from '@/services/staff/treatingPhysicianCatalog';
import {
  dismissTreatingPhysician,
  isDismissedTreatingPhysician,
} from '@/shared/census/treatingPhysicianDismissal';

export interface ClinicalInitialBlockDraft {
  pathology: string;
  treatingPhysicianKey: string;
  specialtySelection: string;
}
export const isKnownSpecialtyOption = (specialty: string): boolean =>
  specialty === '' || SPECIALTY_OPTIONS.includes(specialty as (typeof SPECIALTY_OPTIONS)[number]);
export const buildClinicalInitialBlockDraft = (
  data: PatientData,
  professionalsCatalog: ProfessionalCatalogItem[]
): ClinicalInitialBlockDraft => {
  const specialty = data.specialty || '';
  const isKnownSpecialty = isKnownSpecialtyOption(specialty);
  const matchingProfessional = findProfessionalByRayenIdentity(
    professionalsCatalog,
    data.treatingPhysicianId,
    data.treatingPhysicianName
  );
  const storedPhysicianDismissed = isDismissedTreatingPhysician(data, data);

  return {
    pathology: data.pathology || '',
    treatingPhysicianKey: storedPhysicianDismissed
      ? ''
      : matchingProfessional
        ? professionalCatalogKey(matchingProfessional)
        : data.treatingPhysicianId
          ? `rayen:${data.treatingPhysicianId}`
          : data.treatingPhysicianName
            ? `stored-name:${encodeURIComponent(data.treatingPhysicianName)}`
            : '',
    specialtySelection: isKnownSpecialty ? specialty : 'Otro',
  };
};
export const buildClinicalInitialBlockPatch = (
  changes: Partial<ClinicalInitialBlockDraft>,
  latest: ClinicalInitialBlockDraft,
  professionalsCatalog: ProfessionalCatalogItem[],
  data: PatientData,
  selected: ProfessionalCatalogItem | undefined
): PatientRowPatientPatch | null => {
  const patch: PatientRowPatientPatch = {};
  const { pathology, specialtySelection, treatingPhysicianKey: key } = changes;
  if (pathology !== undefined && pathology !== latest.pathology) patch.pathology = pathology;
  if (specialtySelection !== undefined && specialtySelection !== latest.specialtySelection)
    patch.specialty = specialtySelection as PatientData['specialty'];
  if (key === undefined || key === latest.treatingPhysicianKey) return patch;
  if (!key) {
    if (!data.treatingPhysicianId && !data.treatingPhysicianName) return patch;
    const current = findProfessionalByRayenIdentity(
      professionalsCatalog,
      data.treatingPhysicianId,
      data.treatingPhysicianName
    );
    return {
      ...patch,
      ...dismissTreatingPhysician(data, {
        practitionerId: current?.rayenPractitionerId,
        name: current?.name,
      }),
    };
  }

  if (!selected) return null;
  patch.treatingPhysicianId = selected.rayenPractitionerId;
  patch.treatingPhysicianName = selected.name;
  if (isDismissedTreatingPhysician(data, { ...data, ...patch })) {
    patch.dismissedTreatingPhysician = undefined;
  }
  return patch;
};
