import React from 'react';
import { EmptyBedRow } from '@/features/census/components/EmptyBedRow';
import { PatientRow } from '@/features/census/components/PatientRow';
import {
  firstBottomMenuIndex,
  injectPendingClinicalCribCreateRows,
} from '@/features/census/controllers/censusTableBodyController';
import type { CensusTableBodyProps } from '@/features/census/types/censusTableComponentContracts';
import {
  usePendingClinicalCribCreates,
  usePendingIntentionalClearTargets,
} from '@/features/census/hooks/usePendingBedClearIds';

const CensusTableBodyComponent: React.FC<CensusTableBodyProps> = ({
  unifiedRows,
  currentDateString,
  recordLastUpdated,
  getRecordLastUpdated: externalGetRecordLastUpdated,
  readOnly,
  clinicalEditingDisabled = false,
  columns,
  visibleColumnCount,
  bedTypes,
  role,
  accessProfile,
  clinicalDocumentCountsByBedId,
  dischargedRuts,
  onAction,
  onActivateEmptyBed,
  onBlockEmptyBed,
}) => {
  // Publish committed revisions before clicks without invalidating memoized rows.
  const recordLastUpdatedRef = React.useRef(recordLastUpdated);
  React.useLayoutEffect(() => {
    recordLastUpdatedRef.current = recordLastUpdated;
  }, [recordLastUpdated]);
  const fallbackGetRecordLastUpdated = React.useCallback(() => recordLastUpdatedRef.current, []);
  const getRecordLastUpdated = externalGetRecordLastUpdated ?? fallbackGetRecordLastUpdated;

  const pendingClearTargets = usePendingIntentionalClearTargets(currentDateString);
  // A confirmed crib creation projects its provisional row at click time, exactly
  // like pending clears hide theirs: the per-date queue keeps serializing only the
  // remote commit, never the user's perception.
  const pendingCribCreates = usePendingClinicalCribCreates(currentDateString);
  const projectedRows = React.useMemo(
    () =>
      injectPendingClinicalCribCreateRows({
        unifiedRows,
        pendingCreates: pendingCribCreates,
        pendingClinicalCribClearBedIds: pendingClearTargets.clinicalCribBedIds,
      }),
    [unifiedRows, pendingCribCreates, pendingClearTargets.clinicalCribBedIds]
  );
  const bottomMenuStart = firstBottomMenuIndex(projectedRows);
  const bedsWithOccupiedCrib = React.useMemo(
    () =>
      new Set(
        projectedRows
          .filter(
            row =>
              row.kind === 'occupied' &&
              row.isSubRow &&
              !(
                !row.isPendingCreate &&
                (pendingClearTargets.bedIds.has(row.bed.id) ||
                  pendingClearTargets.clinicalCribBedIds.has(row.bed.id))
              )
          )
          .map(row => row.bed.id)
      ),
    [pendingClearTargets.bedIds, pendingClearTargets.clinicalCribBedIds, projectedRows]
  );

  return (
    <tbody>
      {projectedRows.map((row, index) => {
        const isPendingBedClear = pendingClearTargets.bedIds.has(row.bed.id);
        const isPendingClinicalCribClear = pendingClearTargets.clinicalCribBedIds.has(row.bed.id);

        // A confirmed clear is an optimistic, reversible command. Project its visible result as
        // soon as React Query marks the mutation pending, even when the mutation is still waiting
        // for an earlier write on this date. Remote authority remains definitive: on rejection the
        // pending target disappears and the authoritative occupied row is rendered again.
        if (
          row.kind === 'occupied' &&
          row.isSubRow &&
          !row.isPendingCreate &&
          (isPendingBedClear || isPendingClinicalCribClear)
        ) {
          return null;
        }

        if (
          row.kind === 'empty' ||
          (row.kind === 'occupied' && !row.isSubRow && isPendingBedClear)
        ) {
          return (
            <EmptyBedRow
              key={row.id}
              bed={row.bed}
              columns={columns}
              visibleColumnCount={visibleColumnCount}
              readOnly={readOnly || isPendingBedClear}
              isPendingClear={isPendingBedClear}
              onActivate={onActivateEmptyBed}
              onBlockBed={
                clinicalEditingDisabled || bedsWithOccupiedCrib.has(row.bed.id)
                  ? undefined
                  : onBlockEmptyBed
              }
            />
          );
        }

        return (
          <PatientRow
            // A crib row is also keyed by its mother: another mother is another crib row (ID-05).
            key={row.saveScopeOwner ? `${row.id}:${row.saveScopeOwner}` : row.id}
            bed={row.bed}
            data={row.data}
            currentDateString={currentDateString}
            getRecordLastUpdated={getRecordLastUpdated}
            onAction={onAction}
            readOnly={readOnly || Boolean(row.isPendingCreate)}
            clinicalEditingDisabled={clinicalEditingDisabled}
            actionMenuAlign={index >= bottomMenuStart ? 'bottom' : 'top'}
            isSubRow={row.isSubRow}
            bedType={bedTypes[row.bed.id] ?? row.bed.type}
            role={role}
            accessProfile={accessProfile}
            wasDischargedSameDay={Boolean(
              !row.isSubRow && row.data.rut && dischargedRuts?.has(row.data.rut)
            )}
            clinicalDocumentCount={
              row.isSubRow ? undefined : clinicalDocumentCountsByBedId[row.bed.id]
            }
          />
        );
      })}
    </tbody>
  );
};

export const CensusTableBody = React.memo(CensusTableBodyComponent);
