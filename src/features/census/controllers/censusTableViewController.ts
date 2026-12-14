import type { PatientData } from '@/types/domain/patient';

import { type BedDefinition, BedType } from '@/types/domain/beds';
import { hasMeaningfulPatientIdentity } from '@/features/census/controllers/patientRowStateController';
import { buildClinicalCribScopeOwner } from '@/features/census/controllers/patientRowInputController';

import type { BedTypesById, UnifiedBedRow } from '@/features/census/types/censusTableTypes';

interface BuildVisibleBedsParams {
  beds?: Record<string, PatientData> | null;
  allBeds: BedDefinition[];
  activeExtraBeds: string[];
}

interface BuildBedRowsParams {
  visibleBeds: BedDefinition[];
  beds: Record<string, PatientData> | null | undefined;
}

interface ResolveBedTypesParams {
  visibleBeds: BedDefinition[];
  overrides: Record<string, string> | null | undefined;
}

const isAllowedBedTypeOverride = (value: string | undefined): value is BedType =>
  value === BedType.UTI || value === BedType.UCI || value === BedType.MEDIA;

const hasVisibleBedOccupant = (bedData: PatientData | null | undefined): boolean =>
  Boolean(bedData && (bedData.isBlocked || hasMeaningfulPatientIdentity(bedData)));

const hasVisibleClinicalCrib = (clinicalCrib: PatientData | null | undefined): boolean =>
  Boolean(
    clinicalCrib &&
    (hasMeaningfulPatientIdentity(clinicalCrib) ||
      (clinicalCrib.bedMode === 'Cuna' && clinicalCrib.identityStatus === 'provisional'))
  );

export const buildVisibleBeds = (params: BuildVisibleBedsParams): BedDefinition[] =>
  buildVisibleBedsFromSignature(params.allBeds, resolveVisibleExtraBedsSignature(params));

/**
 * Primitive signature of the extra/historical beds currently visible so callers can memoize
 * `visibleBeds` without churning its array reference on unrelated patient field edits.
 */
export const resolveVisibleExtraBedsSignature = ({
  allBeds,
  activeExtraBeds,
  beds,
}: BuildVisibleBedsParams): string => {
  const activeSet = activeExtraBeds.length > 0 ? new Set(activeExtraBeds) : null;
  const visibleExtraIds: string[] = [];

  for (const bed of allBeds) {
    if (!bed.isExtra) continue;
    if (activeSet?.has(bed.id)) {
      visibleExtraIds.push(bed.id);
      continue;
    }
    if (bed.activationMode === 'historical') {
      const data = beds?.[bed.id];
      if (hasVisibleBedOccupant(data) || hasVisibleClinicalCrib(data?.clinicalCrib)) {
        visibleExtraIds.push(bed.id);
      }
    }
  }

  return visibleExtraIds.join(',');
};

export const buildVisibleBedsFromSignature = (
  allBeds: BedDefinition[],
  visibleExtraBedsSignature: string
): BedDefinition[] => {
  const visibleExtraSet = visibleExtraBedsSignature
    ? new Set(visibleExtraBedsSignature.split(','))
    : null;
  return allBeds.filter(bed => !bed.isExtra || Boolean(visibleExtraSet?.has(bed.id)));
};

export const buildCensusBedRows = ({ visibleBeds, beds }: BuildBedRowsParams): UnifiedBedRow[] => {
  const rows: UnifiedBedRow[] = [];
  for (const bed of visibleBeds) {
    const data = beds?.[bed.id];
    if (data && hasVisibleBedOccupant(data)) {
      rows.push({ kind: 'occupied', id: bed.id, bed, data, isSubRow: false });
    } else if (bed.activationMode !== 'historical') {
      rows.push({ kind: 'empty', id: bed.id, bed });
    }

    // La cuna puede seguir ocupada después de liberar la cama materna.
    if (data?.clinicalCrib && !data.isBlocked && hasVisibleClinicalCrib(data.clinicalCrib)) {
      rows.push({
        kind: 'occupied',
        id: `${bed.id}-cuna`,
        bed,
        data: data.clinicalCrib,
        isSubRow: true,
        saveScopeOwner: buildClinicalCribScopeOwner(data),
      });
    }
  }
  return rows;
};

export const resolveVisibleBedTypes = ({
  visibleBeds,
  overrides,
}: ResolveBedTypesParams): BedTypesById => {
  const bedTypes: BedTypesById = {};

  visibleBeds.forEach(bed => {
    const override = overrides?.[bed.id];
    bedTypes[bed.id] = isAllowedBedTypeOverride(override) ? override : bed.type;
  });

  return bedTypes;
};
