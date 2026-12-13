import type { PatientData } from '@/types/domain/patient';

import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';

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
