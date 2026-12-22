import type { Dispatch, RefObject } from 'react';
import type { RayenStructuralReplan } from './rayenStructuralConvergence';
import {
  rayenSyncExecutionReducer,
  type RayenSyncExecutionAction,
  type RayenSyncExecutionState,
} from './rayenSyncExecutionState';
import type { PreparedRayenSyncContext } from './rayenSyncTemporalContext';

/** What one synchronization holds between its capture and its structural commit. */
export interface RayenSyncRunRegistry {
  /** The confirmed census and the temporal target the capture was prepared against. */
  readonly prepared: { current: PreparedRayenSyncContext | null };
  /** The evidence of the plan under review, to re-plan over a newer census without recapturing. */
  readonly replan: { current: RayenStructuralReplan | null };
  /** Executions whose structural write is in flight; each one removes itself when it settles. */
  readonly persisting: Set<string>;
}

/** One execution as its callers see it: the state, the way to change it and what the run holds. */
export interface RayenSyncExecutionHandle {
  ref: RefObject<RayenSyncExecutionState>;
  dispatch: Dispatch<RayenSyncExecutionAction>;
  run: RayenSyncRunRegistry;
}

export const createRayenSyncRunRegistry = (): RayenSyncRunRegistry => ({
  prepared: { current: null },
  replan: { current: null },
  persisting: new Set(),
});

/** An action that ends the run (failure, cancel), restarts it or commits its structure. */
export const releasesRayenSyncRun = (action: RayenSyncExecutionAction): boolean =>
  action.type === 'cancel' ||
  action.type === 'reset' ||
  (action.type === 'transition' &&
    (action.stage.type === 'failed' || action.stage.type === 'syncing_clinical'));

/** A write in flight keeps its key: it is the one that prevents a second write of the same plan. */
export const releaseRayenSyncRun = (run: RayenSyncRunRegistry): void => {
  run.prepared.current = null;
  run.replan.current = null;
};

/**
 * One step of the execution. The run that the accepted action ends leaves nothing behind for a
 * later one to find, so no caller has to remember to let go of it.
 */
export const stepRayenSyncExecution = (
  state: RayenSyncExecutionState,
  action: RayenSyncExecutionAction,
  run: RayenSyncRunRegistry
): RayenSyncExecutionState => {
  const next = rayenSyncExecutionReducer(state, action);
  if (releasesRayenSyncRun(action) && (next !== state || action.type === 'reset')) {
    releaseRayenSyncRun(run);
  }
  return next;
};
