/**
 * Minimal localStorage helpers shared across profile caches and reactive view preferences.
 */

export interface LocalProfileStore<T> {
  readAll: () => Record<string, T>;
  read: (id: string) => T | null;
  write: (id: string, value: T | null) => void;
  clear: () => void;
}

export const createLocalProfileStore = <T>(storageKey: string): LocalProfileStore<T> => {
  const readAll = (): Record<string, T> => {
    try {
      const raw = globalThis.localStorage?.getItem(storageKey);
      return raw ? (JSON.parse(raw) as Record<string, T>) : {};
    } catch {
      return {};
    }
  };

  return {
    readAll,
    read: id => readAll()[id] ?? null,
    write: (id, value) => {
      try {
        const current = readAll();
        if (value === null) {
          delete current[id];
        } else {
          current[id] = value;
        }
        globalThis.localStorage?.setItem(storageKey, JSON.stringify(current));
      } catch {
        // Storage failures must never block clinical or auth flows.
      }
    },
    clear: () => {
      try {
        globalThis.localStorage?.removeItem(storageKey);
      } catch {
        // Session cleanup must not be blocked by storage availability.
      }
    },
  };
};

export interface LocalStorageSyncStore<T> {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => T;
  getServerSnapshot: () => T;
  set: (next: T) => void;
}

export const createLocalStorageSyncStore = <T>(
  storageKey: string,
  {
    fallback,
    parse,
    serialize,
  }: {
    fallback: T;
    parse: (raw: string | null) => T;
    serialize: (value: T) => string;
  }
): LocalStorageSyncStore<T> => {
  const listeners = new Set<() => void>();
  let hasCached = false;
  let lastRaw: string | null = null;
  let lastValue: T = fallback;
  let sessionOverride: { hasValue: true; value: T } | null = null;

  const getSnapshot = (): T => {
    if (sessionOverride) return sessionOverride.value;
    let raw: string | null;
    try {
      raw = localStorage.getItem(storageKey);
    } catch {
      return fallback;
    }
    if (hasCached && raw === lastRaw) return lastValue;
    lastRaw = raw;
    try {
      lastValue = parse(raw);
    } catch {
      lastValue = fallback;
    }
    hasCached = true;
    return lastValue;
  };

  const notify = () => listeners.forEach(listener => listener());

  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey && event.key !== null) return;
    hasCached = false;
    sessionOverride = null;
    notify();
  };

  return {
    subscribe: listener => {
      if (!listeners.size) window.addEventListener('storage', onStorage);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) window.removeEventListener('storage', onStorage);
      };
    },
    getSnapshot,
    getServerSnapshot: () => fallback,
    set: next => {
      const serialized = serialize(next);
      try {
        localStorage.setItem(storageKey, serialized);
        sessionOverride = null;
        lastRaw = serialized;
        lastValue = next;
        hasCached = true;
      } catch {
        // Keep the choice for this session when storage is unavailable.
        sessionOverride = { hasValue: true, value: next };
      }
      notify();
    },
  };
};
