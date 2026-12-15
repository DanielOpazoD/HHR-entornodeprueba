const listeners = new Set<() => void>();
let timer: number;

function refresh() {
  if (document.visibilityState !== 'hidden') listeners.forEach(read => read());
}

// Share only the wake-up signal. Each screen resolves its own calendar or shift.
export function subscribeVisibleMinute(read: () => void) {
  if (!listeners.size) {
    timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
  }
  listeners.add(read);
  return () => {
    if (!listeners.delete(read) || listeners.size) return;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('focus', refresh);
  };
}
