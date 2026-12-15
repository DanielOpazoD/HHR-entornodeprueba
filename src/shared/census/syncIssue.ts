// A queue read failure must not mask an existing warning. Both screens use the same priority.
export function resolveSyncIssue(
  syncError: boolean,
  { failed, conflict }: { failed: number; conflict: number },
  errorMessage: string
) {
  if (syncError)
    return {
      label: 'Error de sincronización',
      message: errorMessage,
      severity: 'error',
    } as const;
  if (!failed && !conflict) return null;
  const parts = [
    failed > 0 ? `${failed} ${failed === 1 ? 'cambio fallido' : 'cambios fallidos'}` : '',
    conflict > 0 ? `${conflict} ${conflict === 1 ? 'conflicto' : 'conflictos'}` : '',
  ].filter(Boolean);
  return {
    label: 'Cambios pendientes sin sincronizar',
    message: `Hay ${parts.join(' y ')} en este equipo. Revisa la cola local o recarga antes de dar el turno por cerrado.`,
    severity: failed > 0 ? 'error' : 'warning',
  } as const;
}
