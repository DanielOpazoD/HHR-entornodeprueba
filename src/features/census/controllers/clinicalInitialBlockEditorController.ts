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

export type ClinicalInitialBlockEditorPosition = VerticalPlacementPosition;

interface ResolveClinicalInitialBlockEditorPositionParams {
  anchorRect: OverlayAnchorRect;
  viewportWidth: number;
  viewportHeight: number;
  panelWidth?: number;
  panelHeight?: number;
  viewportPadding?: number;
  offset?: number;
}

export const resolveClinicalInitialBlockEditorPosition = ({
  anchorRect,
  viewportWidth,
  viewportHeight,
  panelWidth = 384,
  panelHeight = 248,
  viewportPadding = 8,
  offset = 4,
}: ResolveClinicalInitialBlockEditorPositionParams): ClinicalInitialBlockEditorPosition => {
  const availableHeight = Math.max(0, viewportHeight - viewportPadding * 2);
  const boundedPanelHeight = Math.min(panelHeight, availableHeight);
  const availableWidth = Math.max(0, viewportWidth - viewportPadding * 2);
  const boundedPanelWidth = Math.min(panelWidth, availableWidth);
  const anchorRight = anchorRect.right ?? anchorRect.left;
  const spaceBelow = viewportHeight - viewportPadding - anchorRect.bottom - offset;
  const spaceAbove = anchorRect.top - viewportPadding - offset;
  const placement = spaceBelow >= boundedPanelHeight || spaceBelow >= spaceAbove ? 'bottom' : 'top';
  const preferredTop =
    placement === 'bottom'
      ? anchorRect.bottom + offset
      : anchorRect.top - boundedPanelHeight - offset;

  return {
    top: Math.max(
      viewportPadding,
      Math.min(preferredTop, viewportHeight - boundedPanelHeight - viewportPadding)
    ),
    left: Math.max(
      viewportPadding,
      Math.min(anchorRight - boundedPanelWidth, viewportWidth - boundedPanelWidth - viewportPadding)
    ),
    placement,
  };
};

export interface TopLeftPosition {
  top: number;
  left: number;
}

export type OverlayAnchorRect = Pick<DOMRect, 'top' | 'bottom' | 'left'> & {
  right?: number;
};

export type VerticalPlacement = 'top' | 'bottom';

export interface VerticalPlacementPosition extends TopLeftPosition {
  placement: VerticalPlacement;
}
