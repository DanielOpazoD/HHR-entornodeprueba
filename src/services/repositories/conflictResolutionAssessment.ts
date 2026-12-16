import { isPathWithin } from '@/utils/patchUtils';
import { ConflictResolutionTraceEntry } from '@/services/repositories/conflictResolutionTrace';

const REMOTE_PROTECTED_REASONS = new Set([
  'root_remote_priority',
  'admin_remote_priority',
  'metadata_remote_priority',
]);
const LOCAL_DOMINANT_REASONS = new Set([
  'root_local_priority',
  'clinical_local_priority',
  'handoff_local_priority',
  'staffing_local_priority',
]);

export interface ConflictResolutionAssessment {
  riskLevel: 'low' | 'medium' | 'high';
  reviewRecommended: boolean;
  reviewReasons: string[];
  localDominantPaths: string[];
  remoteProtectedPaths: string[];
}

const dedupe = (items: string[]): string[] => Array.from(new Set(items));

export const assessConflictResolutionTrace = (
  changedPaths: string[],
  traceEntries: ConflictResolutionTraceEntry[]
): ConflictResolutionAssessment => {
  const wildcard = changedPaths.includes('*');
  const relevantEntries =
    wildcard || !changedPaths.length
      ? traceEntries
      : traceEntries.filter(entry => changedPaths.some(path => isPathWithin(entry.path, path)));
  const remoteProtectedPaths = dedupe(
    relevantEntries
      .filter(entry => entry.winner === 'remote' && REMOTE_PROTECTED_REASONS.has(entry.reason))
      .map(entry => entry.path)
  );
  const localDominantPaths = dedupe(
    relevantEntries
      .filter(entry => entry.winner === 'local' && LOCAL_DOMINANT_REASONS.has(entry.reason))
      .map(entry => entry.path)
  );

  const protectedFields = remoteProtectedPaths.length > 0;
  const reviewReasons: string[] = [];
  if (protectedFields) {
    reviewReasons.push('remote_protected_fields_preserved');
    if (wildcard) reviewReasons.push('wildcard_merge_with_remote_protected_fields');
  }

  return {
    riskLevel: !protectedFields ? 'low' : wildcard ? 'high' : 'medium',
    reviewRecommended: protectedFields,
    reviewReasons,
    localDominantPaths,
    remoteProtectedPaths,
  };
};
