export const SESSION_INACTIVITY_WARNING_EVENT = 'hhr:session-inactivity-warning';

export interface SessionInactivityWarningDetail {
  remainingMs: number;
}

export const dispatchSessionInactivityWarning = (remainingMs: number): void => {
  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<SessionInactivityWarningDetail>(SESSION_INACTIVITY_WARNING_EVENT, {
      detail: { remainingMs },
    })
  );
};
