import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { RayenSyncStage } from './rayenSyncExecutionState';

import { cribMovement } from '../domain/rayenPreviewClosePolicy';

/** Clinical and demographic updates follow the same verified write path without a modal. */
export const canSyncWithoutMovementConfirmation = (diff: CensusImportDiff): boolean =>
  !diff.admissions.length &&
  !diff.moves.length &&
  !diff.discharges.length &&
  !diff.reportEgresos?.length &&
  !diff.neonatalSourceChanges?.length &&
  !diff.neonatalPlacementReviews?.length &&
  !diff.maternalDischargeReviews?.length &&
  !diff.clinicalCribDischargeRepairs?.length &&
  !diff.previousDayEdits?.length &&
  !diff.updates.some(cribMovement);

/** A conflict-only plan is already checkpointed, so closing its review must not cancel clinical work. */
export const resolveRayenSnapshotPlanningStage = (
  canSyncAutomatically: boolean,
  hasUnresolvedConflicts: boolean
): RayenSyncStage => {
  if (canSyncAutomatically) return { type: 'syncing_clinical' };
  if (hasUnresolvedConflicts) return { type: 'needs_review', scope: 'structure' };
  return { type: 'awaiting_review' };
};
