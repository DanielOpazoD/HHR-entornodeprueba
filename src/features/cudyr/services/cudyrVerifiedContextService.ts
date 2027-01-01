import { supplementMonths } from '@/services/cudyr/cudyrSupplementService';
import { callCudyrFunction } from '@/services/cudyr/cudyrFunctionsCall';
import type { CudyrVerifiedContext } from '@/services/cudyr/cudyrVerifiedContext';
import {
  guardAuthoringSession,
  type AuthoringSessionGuard,
} from '@/services/session/authoringSession';
export const loadCudyrVerifiedContexts = async (from: string, to: string, signal: AbortSignal) => {
  const guard = guardAuthoringSession({ signal });
  const result: CudyrVerifiedContext[] = [];
  for (const month of supplementMonths(from, to)) {
    const { review } = await callCudyrFunction<{ review: CudyrVerifiedContext | null }>(
      'readCudyrHistory',
      { kind: 'verified-context', month },
      guard
    );
    if (review) result.push(review);
  }
  return result;
};
/** Explicit approval by the responsible reviewer; no CUDYR score or original census is written. */
export const approveCudyrReconstructedCensus = (
  request: {
    month: string;
    expectedRevision: number;
    expectedMonthRevision?: number;
    policyVersion?: 2 | 3;
    operationId: string;
    reason: string;
    days: Array<{ date: string; fingerprint: string; revision?: number }>;
  },
  guard: AuthoringSessionGuard
) => {
  const policyVersion =
    request.policyVersion ??
    (request.days.length > 0 && request.days.every(day => typeof day.revision === 'number')
      ? 3
      : 2);
  return callCudyrFunction<{ persisted: boolean; revision: number; officialVersion?: string }>(
    'archiveCudyrHistory',
    {
      ...request,
      kind: 'save-verified-context',
      action: 'approve_census',
      policyVersion,
      schemaVersion: 1,
      confirmed: true,
    },
    guard
  );
};
