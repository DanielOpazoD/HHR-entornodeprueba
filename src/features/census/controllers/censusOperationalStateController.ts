import type { SyncStatus } from '@/context/dailyRecordContextContracts';
import type { DailyRecordBootstrapPhase } from '@/hooks/controllers/dailyRecordBootstrapController';
import type { CensusViewBranch } from '@/features/census/controllers/censusViewController';

export type CensusOperationalPhase =
  | 'loading_remote'
  | 'using_local_cache'
  | 'reconciling_remote'
  | 'remote_confirmed'
  | 'confirmed_empty'
  | 'sync_pending'
  | 'error';

export interface ResolveCensusOperationalStateInput {
  branch: CensusViewBranch;
  bootstrapPhase: DailyRecordBootstrapPhase;
  syncStatus: SyncStatus;
  hasRecord: boolean;
  isAuthenticated: boolean;
  queuedFailedCount?: number;
  queuedConflictCount?: number;
}

export interface CensusOperationalState {
  phase: CensusOperationalPhase;
  isSettled: boolean;
  shouldShowBanner: boolean;
  label: string;
  message: string;
  severity: 'info' | 'warning' | 'error';
}

export const resolveCensusOperationalState = ({
  branch,
  bootstrapPhase,
  syncStatus,
  hasRecord,
  isAuthenticated,
  queuedFailedCount = 0,
  queuedConflictCount = 0,
}: ResolveCensusOperationalStateInput): CensusOperationalState => {
  if (syncStatus === 'error') {
    return {
      phase: 'error',
      isSettled: false,
      shouldShowBanner: true,
      label: 'Error de sincronización',
      message:
        'El censo local sigue visible, pero la última sincronización reportó un error. Reintenta o recarga antes de tomar el estado como definitivo.',
      severity: 'error',
    };
  }

  const totalQuarantined = queuedFailedCount + queuedConflictCount;
  if (totalQuarantined > 0) {
    const parts = [
      queuedFailedCount > 0
        ? `${queuedFailedCount} ${queuedFailedCount === 1 ? 'cambio fallido' : 'cambios fallidos'}`
        : '',
      queuedConflictCount > 0
        ? `${queuedConflictCount} ${queuedConflictCount === 1 ? 'conflicto' : 'conflictos'}`
        : '',
    ].filter(Boolean);
    return {
      phase: 'error',
      isSettled: false,
      shouldShowBanner: true,
      label: 'Cambios pendientes sin sincronizar',
      message: `Hay ${parts.join(' y ')} en este equipo. Revisa la cola local o recarga antes de dar el turno por cerrado.`,
      severity: queuedFailedCount > 0 ? 'error' : 'warning',
    };
  }

  if (branch === 'empty') {
    if (bootstrapPhase === 'confirmed_empty') {
      return {
        phase: 'confirmed_empty',
        isSettled: true,
        shouldShowBanner: false,
        label: 'Día vacío confirmado',
        message: 'Ya se confirmó que no existe registro para esta fecha.',
        severity: 'info',
      };
    }

    return {
      phase: isAuthenticated ? 'sync_pending' : 'loading_remote',
      isSettled: false,
      shouldShowBanner: false,
      label: isAuthenticated ? 'Verificando censo' : 'Cargando censo',
      message:
        'Aún no se debe interpretar este día como vacío: la app está verificando los últimos datos.',
      severity: 'warning',
    };
  }

  if (hasRecord && bootstrapPhase === 'record_ready') {
    return {
      phase: 'remote_confirmed',
      isSettled: true,
      shouldShowBanner: false,
      label: 'Censo sincronizado',
      message: 'El registro diario está listo para operar.',
      severity: 'info',
    };
  }

  if (hasRecord && bootstrapPhase === 'local_only') {
    return {
      phase: 'using_local_cache',
      isSettled: false,
      shouldShowBanner: false,
      label: 'Mostrando copia local',
      message: 'El censo visible se mantiene disponible mientras se confirman los últimos datos.',
      severity: 'warning',
    };
  }

  if (hasRecord) {
    return {
      phase: 'reconciling_remote',
      isSettled: false,
      shouldShowBanner: false,
      label: 'Actualizando censo',
      message: 'El censo ya es visible mientras se confirman los últimos datos.',
      severity: 'info',
    };
  }

  return {
    phase: 'loading_remote',
    isSettled: false,
    shouldShowBanner: false,
    label: 'Cargando censo',
    message:
      'La app está cargando el registro diario antes de mostrar pacientes o confirmar vacío.',
    severity: 'info',
  };
};
