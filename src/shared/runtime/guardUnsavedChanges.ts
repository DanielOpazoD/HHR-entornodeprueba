// Each owner releases only its own warning. Never submit a draft from beforeunload.
export function guardUnsavedChanges() {
  if (typeof window === 'undefined') return;
  const warn = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', warn);
  return () => window.removeEventListener('beforeunload', warn);
}
