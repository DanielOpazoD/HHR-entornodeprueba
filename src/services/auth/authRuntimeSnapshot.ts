import type { AuthSessionState, AuthSessionStatus } from '@/types/authSessionTypes';
import {
  getAuthBootstrapPendingAgeMs,
  isAuthBootstrapPending,
} from '@/services/auth/authBootstrapState';
import { hasRecentManualLogout } from '@/services/auth/authLogoutState';
import {
  resolveAuthBootstrapBudget,
  type AuthBootstrapBudgetProfile,
} from '@/services/auth/authBootstrapBudgets';
import type { OperationalRuntimeState } from '@/shared/observability/operationalRuntimeState';
import {
  getAuthClaimSyncSnapshot,
  type AuthClaimSyncStatus,
} from '@/services/auth/authClaimSyncService';

export type AuthRuntimeState = 'ok' | OperationalRuntimeState;

export interface AuthRuntimeSnapshot {
  sessionStatus: AuthSessionStatus;
  authLoading: boolean;
  isFirebaseConnected: boolean;
  isOnline: boolean;
  bootstrapPending: boolean;
  pendingAgeMs: number;
  budgetProfile: AuthBootstrapBudgetProfile;
  timeoutMs: number;
  runtimeState: AuthRuntimeState;
  issues: string[];
  claimSyncStatus?: AuthClaimSyncStatus;
  claimSyncIssue?: string;
}

export interface BuildAuthRuntimeSnapshotInput {
  sessionState: AuthSessionState;
  authLoading: boolean;
  isFirebaseConnected: boolean;
  isOnline: boolean;
}

export const buildAuthRuntimeSnapshot = (
  input: BuildAuthRuntimeSnapshotInput
): AuthRuntimeSnapshot => {
  const bootstrapPending = isAuthBootstrapPending();
  const pendingAgeMs = getAuthBootstrapPendingAgeMs();
  const budget = resolveAuthBootstrapBudget({
    hasRecentManualLogout: hasRecentManualLogout(),
    isOnline: input.isOnline,
    hasPendingRedirect: bootstrapPending,
  });
  const claimSync = getAuthClaimSyncSnapshot();

  let runtimeState: AuthRuntimeState = 'ok';
  if (input.sessionState.status === 'unauthorized') {
    runtimeState = 'unauthorized';
  } else if (input.sessionState.status === 'auth_error') {
    runtimeState = input.sessionState.error.retryable ? 'retryable' : 'blocked';
  } else if (input.authLoading) {
    runtimeState = bootstrapPending || pendingAgeMs > 0 ? 'recoverable' : 'degraded';
  } else if (
    input.sessionState.status === 'authorized' &&
    !input.isFirebaseConnected &&
    !input.isOnline
  ) {
    runtimeState = 'degraded';
  } else if (input.sessionState.status === 'authorized' && claimSync.status === 'failed') {
    runtimeState = 'degraded';
  }

  const issues = [
    ...(bootstrapPending
      ? ['El bootstrap de autenticacion sigue pendiente y puede requerir recuperacion.']
      : []),
    ...(input.sessionState.status === 'unauthorized'
      ? ['La sesion actual no tiene autorizacion valida para el acceso solicitado.']
      : []),
    ...(input.sessionState.status === 'auth_error'
      ? [input.sessionState.error.message || 'La autenticacion encontro un error operativo.']
      : []),
    ...(input.sessionState.status === 'authorized' && claimSync.status === 'failed'
      ? [
          claimSync.lastErrorMessage
            ? `El claim de rol no se pudo sincronizar: ${claimSync.lastErrorMessage}`
            : 'El claim de rol no se pudo sincronizar y la sesión quedó degradada.',
        ]
      : []),
    ...(!input.isOnline && !input.isFirebaseConnected
      ? ['Firebase no esta conectado mientras el cliente permanece sin red.']
      : []),
  ];

  return {
    sessionStatus: input.sessionState.status,
    authLoading: input.authLoading,
    isFirebaseConnected: input.isFirebaseConnected,
    isOnline: input.isOnline,
    bootstrapPending,
    pendingAgeMs,
    budgetProfile: budget.profile,
    timeoutMs: budget.timeoutMs,
    runtimeState,
    issues,
    claimSyncStatus: claimSync.status,
    claimSyncIssue: claimSync.lastErrorMessage,
  };
};
