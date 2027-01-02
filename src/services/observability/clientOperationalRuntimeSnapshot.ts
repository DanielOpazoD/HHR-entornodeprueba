import type { AuthRuntimeSnapshot } from '@/services/auth/authRuntimeSnapshot';
import type { OperationalRuntimeState } from '@/shared/observability/operationalRuntimeState';
import type { LocalPersistenceRuntimeSnapshot } from '@/services/storage/indexeddb/indexedDbCore';

export type ClientOperationalRuntimeState = 'ok' | OperationalRuntimeState;

export interface SyncRuntimeTelemetry {
  pending: number;
  failed: number;
  conflict: number;
  retrying: number;
  orphanedTasks?: number;
  oldestPendingAgeMs: number;
  oldestDirectQueueAgeMs?: number;
  batchSize: number;
  oldestPendingBudgetState?: 'ok' | 'warning' | 'critical';
  retryingBudgetState?: 'ok' | 'warning' | 'critical';
  runtimeState?: 'ok' | 'degraded' | 'blocked';
  readState?: 'ok' | 'unavailable';
  issues?: string[];
}

export interface ClientOperationalRuntimeSnapshot {
  auth: AuthRuntimeSnapshot;
  localPersistence: LocalPersistenceRuntimeSnapshot;
  sync: SyncRuntimeTelemetry;
  runtimeState: ClientOperationalRuntimeState;
  degradedLocalPersistence: boolean;
  syncReadUnavailable: boolean;
  issues: string[];
}

const RUNTIME_PRIORITY: Array<ClientOperationalRuntimeState> = [
  'unauthorized',
  'blocked',
  'recoverable',
  'retryable',
  'degraded',
  'ok',
];

const resolveHighestPriorityRuntimeState = (
  states: ClientOperationalRuntimeState[]
): ClientOperationalRuntimeState => RUNTIME_PRIORITY.find(state => states.includes(state)) || 'ok';

const mapSyncRuntimeState = (sync: SyncRuntimeTelemetry): ClientOperationalRuntimeState => {
  if (sync.readState === 'unavailable') {
    return 'blocked';
  }

  if (sync.runtimeState === 'blocked') {
    return 'blocked';
  }

  if (sync.runtimeState === 'degraded') {
    return 'degraded';
  }

  return 'ok';
};

export const buildClientOperationalRuntimeSnapshot = ({
  auth,
  localPersistence,
  sync,
}: {
  auth: AuthRuntimeSnapshot;
  localPersistence: LocalPersistenceRuntimeSnapshot;
  sync: SyncRuntimeTelemetry;
}): ClientOperationalRuntimeSnapshot => {
  const syncRuntimeState = mapSyncRuntimeState(sync);
  const runtimeState = resolveHighestPriorityRuntimeState([
    auth.runtimeState,
    localPersistence.runtimeState,
    syncRuntimeState,
  ]);
  const degradedLocalPersistence =
    localPersistence.runtimeState !== 'ok' || sync.readState === 'unavailable';
  const issues = [
    ...(auth.issues || []),
    ...(sync.issues || []),
    ...(sync.readState === 'unavailable'
      ? ['No fue posible inspeccionar los respaldos CUDYR locales.']
      : []),
  ];

  return {
    auth,
    localPersistence,
    sync,
    runtimeState,
    degradedLocalPersistence,
    syncReadUnavailable: sync.readState === 'unavailable',
    issues,
  };
};
