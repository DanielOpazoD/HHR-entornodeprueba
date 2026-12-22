import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenSyncExecutionIdentity } from './rayenSyncExecutionState';
import { defaultMonotonicNow, elapsedMilliseconds } from '../domain/rayenSyncPerformance';

export interface RayenStructuralReplan extends RayenSyncExecutionIdentity {
  requestId: string;
  selectedDate: string;
  clinicalDay: string;
  /** Aggregate-only marker used to separate human review from active processing. */
  reviewStartedAtMs?: number;
  replan: (record: DailyRecord) => Promise<CensusImportDiff>;
}

export const startRayenStructuralReviewTiming = (
  plan: RayenStructuralReplan,
  now: () => number = defaultMonotonicNow
): RayenStructuralReplan => ({ ...plan, reviewStartedAtMs: now() });

export const consumeRayenStructuralReviewTiming = (
  plan: RayenStructuralReplan,
  now: () => number = defaultMonotonicNow
): { plan: RayenStructuralReplan; durationMs: number | null } => {
  if (plan.reviewStartedAtMs == null) return { plan, durationMs: null };
  const { reviewStartedAtMs, ...unmeasuredPlan } = plan;
  return {
    plan: unmeasuredPlan,
    durationMs: elapsedMilliseconds(reviewStartedAtMs, now()),
  };
};

export const matchesRayenStructuralReplan = (
  plan: RayenStructuralReplan | null | undefined,
  identity: RayenSyncExecutionIdentity
): plan is RayenStructuralReplan =>
  Boolean(
    plan &&
    plan.runId === identity.runId &&
    plan.requestId === identity.requestId &&
    plan.selectedDate === identity.selectedDate
  );
