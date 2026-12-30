export type AppBuildUpdateReason = 'new-version' | 'chunk-load-error';

export interface AvailableBuildUpdate {
  localVersion: string | null;
  serverVersion: string | null;
  buildDate: string;
  reason: AppBuildUpdateReason;
}

const listeners = new Set<() => void>();
let currentUpdate: AvailableBuildUpdate | null = null;

const notifyListeners = (): void => {
  listeners.forEach(listener => listener());
};

const isSameUpdate = (a: AvailableBuildUpdate | null, b: AvailableBuildUpdate | null): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.localVersion === b.localVersion &&
    a.serverVersion === b.serverVersion &&
    a.buildDate === b.buildDate &&
    a.reason === b.reason
  );
};

export const getAvailableBuildUpdate = (): AvailableBuildUpdate | null => currentUpdate;

export const subscribeAvailableBuildUpdate = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const publishAvailableBuildUpdate = (update: AvailableBuildUpdate): void => {
  const nextReason: AppBuildUpdateReason =
    currentUpdate?.reason === 'chunk-load-error' || update.reason === 'chunk-load-error'
      ? 'chunk-load-error'
      : 'new-version';
  const next: AvailableBuildUpdate = {
    localVersion: update.localVersion ?? currentUpdate?.localVersion ?? null,
    serverVersion: update.serverVersion ?? currentUpdate?.serverVersion ?? null,
    buildDate: update.buildDate || currentUpdate?.buildDate || '',
    reason: nextReason,
  };
  if (isSameUpdate(currentUpdate, next)) return;
  currentUpdate = next;
  notifyListeners();
};

export const markChunkLoadUpdateSuspected = (): void => {
  publishAvailableBuildUpdate({
    localVersion: currentUpdate?.localVersion ?? null,
    serverVersion: currentUpdate?.serverVersion ?? null,
    buildDate: currentUpdate?.buildDate ?? '',
    reason: 'chunk-load-error',
  });
};

export const clearAvailableBuildUpdate = (): void => {
  if (currentUpdate === null) return;
  currentUpdate = null;
  notifyListeners();
};
