/**
 * Online write-authority contracts and durable CUDYR archive outbox row types.
 */
import type { UserRole } from '@/types/authRoleTypes';

export interface SyncTask {
  id?: number;
  opId: string;
  type: 'ARCHIVE_CUDYR';
  payload: unknown;
  timestamp: number;
  retryCount: number;
  nextAttemptAt?: number;
  status: 'PENDING' | 'PROCESSING' | 'FAILED' | 'RETIRED';
  error?: string;
  lastErrorCode?: string;
  lastErrorCategory?: 'conflict' | 'authorization' | 'validation' | 'network' | 'unknown';
  lastErrorSeverity?: 'low' | 'medium' | 'high' | 'critical';
  lastErrorAction?: string;
  lastErrorAt?: number;
  key?: string;
  ownerKey?: string;
  writerRole?: UserRole;
  leaseOwner?: string;
  leaseUntil?: number;
  attemptId?: string;
  processingStartedAt?: number;
  preOutboxHoldUntil?: number;
  /** Set at logout on shared computers; cleared on active drain and pruned after 72h. */
  retainedAt?: number;
}

export type SyncTaskResolution =
  'accepted' | 'replayed' | 'merged' | 'blocked' | 'stale' | 'already_applied';

export interface SyncTaskContract {
  expectedVersion?: string;
  acceptedVersion?: string;
  acceptedRevision?: number;
  baseRevision?: number;
  recordRevision?: string;
  clinicalEpisodeKeys?: string[];
  changedPaths?: string[];
  mutationId?: string;
  mutationIds?: string[];
  clientId?: string;
  tabId?: string;
  resolution?: SyncTaskResolution;
}
