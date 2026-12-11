export const OPEN_LOCAL_SYNC_QUEUE_EVENT = 'hhr:open-local-sync-queue';

export const requestOpenLocalSyncQueue = (): void => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_LOCAL_SYNC_QUEUE_EVENT));
};

export const subscribeOpenLocalSyncQueue = (handler: () => void): (() => void) => {
  if (typeof window === 'undefined') return () => undefined;
  const listener = () => {
    handler();
  };
  window.addEventListener(OPEN_LOCAL_SYNC_QUEUE_EVENT, listener);
  return () => {
    window.removeEventListener(OPEN_LOCAL_SYNC_QUEUE_EVENT, listener);
  };
};
