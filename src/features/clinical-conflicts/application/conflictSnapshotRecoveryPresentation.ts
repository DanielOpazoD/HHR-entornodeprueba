import type { ConflictSnapshotRecoveryEvidence } from '@/features/clinical-conflicts/application/dailyRecordConflictRecoveryPort';

export type ConflictSnapshotRecoveryStateKind =
  | 'recoverable'
  | 'not_saved'
  | 'expired_ttl'
  | 'permission_denied'
  | 'query_unavailable'
  | 'saved_but_unavailable'
  | 'unknown_empty';

export interface ConflictSnapshotRecoveryState {
  kind: ConflictSnapshotRecoveryStateKind;
  title: string;
  message: string;
}

export const resolveConflictSnapshotRecoveryState = ({
  date,
  snapshotCount,
  snapshotRecovery,
  now,
}: {
  date?: string;
  snapshotCount: number;
  snapshotRecovery?: ConflictSnapshotRecoveryEvidence | null;
  now?: Date;
}): ConflictSnapshotRecoveryState => {
  const day = date || 'este día';
  if (snapshotCount > 0) {
    return {
      kind: 'recoverable',
      title: 'Respaldos recuperables',
      message: `${snapshotCount} versiones en conflicto siguen disponibles para ${day}.`,
    };
  }

  if (snapshotRecovery?.status === 'failed' && snapshotRecovery.unavailableReason) {
    if (snapshotRecovery.unavailableReason === 'permission_denied') {
      return {
        kind: 'permission_denied',
        title: 'Sin permiso para consultar respaldos',
        message:
          `No fue posible consultar las versiones en conflicto para ${day}. ` +
          'Reintenta con perfil administrador o Hospitalizados HHR vigente. ' +
          'Si tu perfil ya corresponde, solicita revisión de permisos de acceso.',
      };
    }

    if (snapshotRecovery.unavailableReason === 'query_index_missing') {
      return {
        kind: 'query_unavailable',
        title: 'Consulta de respaldos no disponible',
        message:
          `No fue posible consultar las versiones en conflicto para ${day} porque la consulta de respaldos no está disponible en el servidor. ` +
          'El centro queda abierto para que el incidente siga visible y accionable.',
      };
    }

    return {
      kind: 'query_unavailable',
      title: 'No se pudieron consultar los respaldos',
      message:
        `No fue posible consultar las versiones en conflicto para ${day}. ` +
        'Revisa tu conexión o los permisos de tu cuenta.',
    };
  }

  if (snapshotRecovery?.status === 'failed') {
    return {
      kind: 'not_saved',
      title: 'Respaldos no guardados',
      message:
        `Se registró un conflicto automático para ${day}, ` +
        'pero las copias de recuperación no pudieron guardarse.',
    };
  }

  if (snapshotRecovery?.status === 'saved' && (snapshotRecovery.snapshotIds?.length || 0) > 0) {
    const nowMs = now?.getTime() ?? Date.now();
    const expiresAtMs = snapshotRecovery.expiresAt
      ? new Date(snapshotRecovery.expiresAt).getTime()
      : NaN;
    if (
      snapshotRecovery.unavailableReason === 'expired_ttl' ||
      (Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs)
    ) {
      return {
        kind: 'expired_ttl',
        title: 'Respaldos vencidos',
        message:
          `Se registraron copias de conflicto para ${day}, ` +
          'pero el plazo de recuperación ya venció. La auditoría permanente sigue disponible.',
      };
    }

    if (snapshotRecovery.unavailableReason === 'permission_denied') {
      return {
        kind: 'permission_denied',
        title: 'Respaldos sin permiso de lectura',
        message:
          `Se registraron copias de conflicto para ${day}, ` +
          'pero la cuenta actual no tiene permisos para leerlas. ' +
          'Reintenta con perfil administrador o Hospitalizados HHR vigente.',
      };
    }

    if (snapshotRecovery.unavailableReason === 'query_index_missing') {
      return {
        kind: 'query_unavailable',
        title: 'Consulta de respaldos no disponible',
        message:
          `Se registraron copias de conflicto para ${day}, ` +
          'pero la consulta de recuperación no está disponible en el servidor. ' +
          'El centro queda abierto para que el incidente siga visible y accionable.',
      };
    }

    return {
      kind: 'saved_but_unavailable',
      title: 'Respaldos no disponibles',
      message:
        `Se registraron copias de conflicto para ${day}, ` +
        'pero ya vencieron o no están disponibles para la cuenta actual.',
    };
  }

  return {
    kind: 'unknown_empty',
    title: 'Sin respaldos recuperables',
    message:
      `Para ${day} no hay copias recuperables de versiones en conflicto. ` +
      'Si se registró un conflicto automático, las copias pudieron no guardarse, ' +
      'haber vencido o no estar disponibles para la cuenta actual.',
  };
};
