import type { UserHealthStatus } from '@/services/admin/healthService';

export interface SystemHealthThresholds {
  warningPendingMutations: number;
  criticalPendingMutations: number;
  warningRepositoryWarningCount: number;
  criticalRepositoryWarningCount: number;
  warningSlowRepositoryOperationMs: number;
  criticalSlowRepositoryOperationMs: number;
}

export const DEFAULT_SYSTEM_HEALTH_THRESHOLDS: SystemHealthThresholds = {
  warningPendingMutations: 1,
  criticalPendingMutations: 8,
  warningRepositoryWarningCount: 1,
  criticalRepositoryWarningCount: 5,
  warningSlowRepositoryOperationMs: 350,
  criticalSlowRepositoryOperationMs: 800,
};

export interface SystemHealthState {
  level: 'healthy' | 'warning' | 'critical';
  badgeLabel: 'SALUDABLE' | 'ADVERTENCIA' | 'CRITICO';
  badgeClassName: string;
  cardClassName: string;
  actionHint: string;
  reasons: string[];
  recommendedActions: string[];
}

export const evaluateSystemHealthState = (
  status: UserHealthStatus,
  thresholds: SystemHealthThresholds = DEFAULT_SYSTEM_HEALTH_THRESHOLDS
): SystemHealthState => {
  const reasons: string[] = [];

  if (!status.isOnline) reasons.push('usuario sin conectividad');
  if (status.failedSyncTasks > 0) reasons.push('hay respaldos CUDYR fallidos');
  if (status.pendingMutations >= thresholds.warningPendingMutations)
    reasons.push('mutaciones pendientes acumuladas');
  if (status.degradedLocalPersistence) reasons.push('persistencia local degradada');
  if (status.isOutdated) reasons.push('cliente desactualizado o incompatible');
  if (status.repositoryWarningCount > 0) reasons.push('operaciones lentas del repositorio');
  if (status.slowestRepositoryOperationMs >= thresholds.warningSlowRepositoryOperationMs)
    reasons.push('operaciones críticas con latencia elevada');

  const hasCriticalVolume =
    status.failedSyncTasks > 0 ||
    status.pendingMutations >= thresholds.criticalPendingMutations ||
    status.degradedLocalPersistence ||
    status.isOutdated ||
    status.repositoryWarningCount >= thresholds.criticalRepositoryWarningCount ||
    status.slowestRepositoryOperationMs >= thresholds.criticalSlowRepositoryOperationMs;

  if (hasCriticalVolume) {
    return {
      level: 'critical',
      badgeLabel: 'CRITICO',
      badgeClassName: 'bg-red-500 text-white',
      cardClassName: 'from-red-50 to-red-100 border-red-200',
      actionHint: 'Acción: revisar conectividad, permisos y versión del equipo.',
      reasons,
      recommendedActions: [
        'Verificar permisos, conectividad y versión activa del usuario.',
        'Recargar la aplicación si el cliente está desactualizado o en persistencia degradada.',
        'Revisar incidentes y respaldos CUDYR pendientes si el estado persiste.',
      ],
    };
  }

  const hasWarning =
    !status.isOnline ||
    status.pendingMutations >= thresholds.warningPendingMutations ||
    status.pendingSyncTasks > 0 ||
    status.repositoryWarningCount >= thresholds.warningRepositoryWarningCount ||
    status.slowestRepositoryOperationMs >= thresholds.warningSlowRepositoryOperationMs;

  if (hasWarning) {
    return {
      level: 'warning',
      badgeLabel: 'ADVERTENCIA',
      badgeClassName: 'bg-amber-500 text-white',
      cardClassName: 'from-amber-50 to-amber-100 border-amber-200',
      actionHint: 'Acción: monitorear pendientes y validar conectividad estable del usuario.',
      reasons,
      recommendedActions: [
        'Monitorear que los pendientes no crezcan durante los próximos minutos.',
        'Confirmar conectividad estable del usuario.',
        'Revisar incidentes recientes si los respaldos CUDYR siguen pendientes.',
      ],
    };
  }

  return {
    level: 'healthy',
    badgeLabel: 'SALUDABLE',
    badgeClassName: 'bg-emerald-500 text-white',
    cardClassName: 'from-emerald-50 to-white border-emerald-100',
    actionHint: 'Acción: sin intervención. Estado operativo estable.',
    reasons: ['estado operativo estable'],
    recommendedActions: ['Sin acción correctiva requerida.'],
  };
};
