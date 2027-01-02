import type { PatientData } from '@/types/domain/patient';

import { type BedDefinition, BedType } from '@/types/domain/beds';
import { hasMeaningfulPatientIdentity } from '@/utils/patientDocumentIdentity';
import { buildClinicalCribScopeOwner } from '@/features/census/controllers/patientRowInputController';

import type { BedTypesById, UnifiedBedRow } from '@/features/census/types/censusTableTypes';

interface BuildVisibleBedsParams {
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

/**
 * Primitive signature of the extra/historical beds currently visible so callers can memoize
 * `visibleBeds` without churning its array reference on unrelated patient field edits.
 */
export const resolveVisibleExtraBedsSignature = ({
  allBeds,
  activeExtraBeds,
}: BuildVisibleBedsParams): string => {
  const activeSet = activeExtraBeds.length > 0 ? new Set(activeExtraBeds) : null;
  const visibleExtraIds: string[] = [];

  for (const bed of allBeds) {
    if (!bed.isExtra) continue;
    if (activeSet?.has(bed.id)) {
      visibleExtraIds.push(bed.id);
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
    } else {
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

// Only occupied rows (including cribs) count toward the last four menus.
export const firstBottomMenuIndex = (rows: UnifiedBedRow[]): number => {
  let occupied = 0;
  for (let index = rows.length - 1; index >= 0; index--) {
    if (rows[index]?.kind !== 'occupied') continue;
    occupied += 1;
    if (occupied === 4) return index;
  }
  return 0;
};

interface InjectPendingClinicalCribCreateRowsParams {
  unifiedRows: UnifiedBedRow[];
  pendingCreates: ReadonlyMap<string, PatientData>;
  /** Beds whose confirmed crib clear is still pending: a re-creation there must project too. */
  pendingClinicalCribClearBedIds: ReadonlySet<string>;
}

/**
 * Projects pending guarded crib creations as provisional sub-rows, mirroring how
 * pending clears hide rows: the visual result appears the moment the user
 * confirms, while the per-date queue keeps protecting only the remote commit.
 * Remote authority stays definitive — when the mutation settles, the row either
 * becomes the record's real crib or disappears with the rejected mutation.
 */
export const injectPendingClinicalCribCreateRows = ({
  unifiedRows,
  pendingCreates,
  pendingClinicalCribClearBedIds,
}: InjectPendingClinicalCribCreateRowsParams): UnifiedBedRow[] => {
  if (pendingCreates.size === 0) return unifiedRows;

  const bedsWithRecordCrib = new Set(
    unifiedRows.filter(row => row.kind === 'occupied' && row.isSubRow).map(row => row.bed.id)
  );

  const augmentedRows: UnifiedBedRow[] = [];
  unifiedRows.forEach(row => {
    augmentedRows.push(row);
    if (row.kind !== 'occupied' || row.isSubRow) return;
    const pendingCrib = pendingCreates.get(row.bed.id);
    if (!pendingCrib) return;
    // The record's own crib row wins unless a pending clear is hiding it (a
    // clear-then-recreate sequence must still show the recreated draft).
    if (bedsWithRecordCrib.has(row.bed.id) && !pendingClinicalCribClearBedIds.has(row.bed.id)) {
      return;
    }
    if (row.data.isBlocked) return;
    // Distinct id: while a pending clear hides the record's crib row, both rows
    // coexist in the array and React keys must not collide.
    augmentedRows.push({
      kind: 'occupied',
      id: `${row.bed.id}-cuna-pendiente`,
      bed: row.bed,
      data: pendingCrib,
      isSubRow: true,
      isPendingCreate: true,
    });
  });
  return augmentedRows;
};
