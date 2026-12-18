// Background work on other dates does not describe the open census or handoff.
export const resolveSyncIssue = (syncError: boolean, message: string) =>
  syncError ? { label: 'Guardado sin confirmar', message, severity: 'error' as const } : null;
