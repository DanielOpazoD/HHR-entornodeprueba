import type { PatientData } from '@/types/domain/patient';

import { SPECIALTY_OPTIONS } from '@/constants/clinicalSpecialtyConstants';
import type { ProfessionalCatalogItem } from '@/types/domain/professionals';
import type { PatientRowPatientPatch } from '@/features/census/components/patient-row/patientRowContracts';
import {
  findProfessionalByCatalogKey,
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
  physicianTouched: boolean;
  specialtySelection: string;
  initialPathology: string;
  specialtyTouched: boolean;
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
    physicianTouched: false,
    specialtyTouched: false,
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
    initialPathology: data.pathology || '',
  };
};
export const buildClinicalInitialBlockPatch = (
  draft: ClinicalInitialBlockDraft,
  professionalsCatalog: ProfessionalCatalogItem[],
  data: PatientData
): PatientRowPatientPatch => {
  // Compare with the opening snapshot. Other fields may have changed remotely while editing.
  const patch: PatientRowPatientPatch = {};
  if (draft.pathology !== draft.initialPathology) patch.pathology = draft.pathology;
  if (draft.specialtyTouched)
    patch.specialty = draft.specialtySelection as PatientData['specialty'];
  if (!draft.physicianTouched) return patch;

  const key = draft.treatingPhysicianKey;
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

  const selected = findProfessionalByCatalogKey(professionalsCatalog, key);
  patch.treatingPhysicianId = selected
    ? selected.rayenPractitionerId
    : key.startsWith('rayen:')
      ? key.slice('rayen:'.length)
      : data.treatingPhysicianId;
  patch.treatingPhysicianName = selected?.name ?? data.treatingPhysicianName;
  if (isDismissedTreatingPhysician(data, { ...data, ...patch })) {
    patch.dismissedTreatingPhysician = undefined;
  }
  return patch;
};
