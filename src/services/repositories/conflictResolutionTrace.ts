import { decideScalarByPolicy } from '@/services/repositories/conflictResolutionPolicy';

export type ConflictResolutionStrategy =
  | 'scalar_policy'
  | 'merge_array_by_id'
  | 'merge_unique_primitive_array'
  | 'merge_fixed_staffing_slots'
  | 'merge_object'
  | 'merge_patient'
  | 'merge_beds'
  | 'copy_preferred_active_devices'
  | 'copy_local_value'
  | 'copy_remote_value';

export interface ConflictResolutionTraceEntry {
  path: string;
  strategy: ConflictResolutionStrategy;
  winner: 'local' | 'remote' | 'merged';
  reason: string;
}

export interface ConflictResolutionTrace {
  policyVersion: string;
  entries: ConflictResolutionTraceEntry[];
}

export interface ConflictResolutionTraceContext {
  entries: ConflictResolutionTraceEntry[];
  add: (entry: ConflictResolutionTraceEntry) => void;
}

export const createConflictResolutionTraceContext = (): ConflictResolutionTraceContext => {
  const entries: ConflictResolutionTraceEntry[] = [];
  return {
    entries,
    add: entry => {
      entries.push(entry);
    },
  };
};

export const resolveScalarWithTrace = (
  path: string,
  remote: unknown,
  local: unknown,
  preferLocal: boolean,
  trace?: ConflictResolutionTraceContext
): unknown => {
  const { value, winner, reason } = decideScalarByPolicy(path, remote, local, preferLocal);
  trace?.add({ path, strategy: 'scalar_policy', winner, reason });
  return value;
};

export const staleEpisodeTrace = (
  path: string,
  narrative: boolean
): ConflictResolutionTraceEntry => ({
  path,
  strategy: narrative ? 'scalar_policy' : 'copy_remote_value',
  winner: 'remote',
  reason: narrative
    ? 'remote_episode_prevents_stale_local_narrative'
    : 'remote_episode_prevents_stale_local_structured_narrative',
});
