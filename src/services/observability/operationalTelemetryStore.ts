import { getSessionOwner } from '@/services/session/sessionStorageTransition';
import type { OperationalTelemetryEvent } from '@/shared/observability/operationalTelemetryTypes';
import {
  canUseOperationalTelemetryLocalStorage,
  OPERATIONAL_TELEMETRY_STORAGE_KEY,
  sanitizePersistedOperationalTelemetryEvent,
  trimOperationalTelemetryEvents,
} from '@/services/observability/operationalTelemetrySupport';

type LocalTelemetryEvent = OperationalTelemetryEvent & { localOwnerKey?: string | null };
let memoryEvents: LocalTelemetryEvent[] = [];
const PERSIST_DEBOUNCE_MS = 500;
let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPersistErrorHandler: ((error: unknown) => void) | undefined;
let flushListenersAttached = false;

export const flushOperationalTelemetryStore = (): void => {
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer);
    pendingPersistTimer = null;
  }
  const onPersistError = pendingPersistErrorHandler;
  pendingPersistErrorHandler = undefined;
  if (!canUseOperationalTelemetryLocalStorage()) {
    return;
  }
  try {
    window.localStorage.setItem(OPERATIONAL_TELEMETRY_STORAGE_KEY, JSON.stringify(memoryEvents));
  } catch (error) {
    onPersistError?.(error);
  }
};

const ensureFlushListeners = (): void => {
  if (flushListenersAttached || typeof window === 'undefined') return;
  flushListenersAttached = true;
  const flushIfPending = () => {
    if (pendingPersistTimer !== null) {
      flushOperationalTelemetryStore();
    }
  };
  window.addEventListener('pagehide', flushIfPending);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushIfPending();
    });
  }
};

export const persistOperationalTelemetryEvents = (
  events: LocalTelemetryEvent[],
  options: { onPersistError?: (error: unknown) => void } = {}
): void => {
  memoryEvents = trimOperationalTelemetryEvents(events);

  if (!canUseOperationalTelemetryLocalStorage()) {
    return;
  }

  ensureFlushListeners();
  pendingPersistErrorHandler = options.onPersistError;
  if (memoryEvents.length === 0) {
    // Clearing telemetry must take effect synchronously so shared-computer/reset reads never
    // re-hydrate stale localStorage entries.
    flushOperationalTelemetryStore();
    return;
  }
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer);
  }
  pendingPersistTimer = setTimeout(() => {
    flushOperationalTelemetryStore();
  }, PERSIST_DEBOUNCE_MS);
};

const readRetainedOperationalTelemetryEvents = (
  options: { onReadError?: (error: unknown) => void } = {}
): LocalTelemetryEvent[] => {
  if (memoryEvents.length > 0) {
    return memoryEvents;
  }

  if (!canUseOperationalTelemetryLocalStorage()) {
    return [];
  }

  try {
    const raw = window.localStorage.getItem(OPERATIONAL_TELEMETRY_STORAGE_KEY);
    if (!raw) return [];

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    memoryEvents = trimOperationalTelemetryEvents(
      parsed
        .map((value: unknown) => {
          const event = sanitizePersistedOperationalTelemetryEvent(value);
          return event
            ? {
                ...event,
                localOwnerKey:
                  value &&
                  typeof value === 'object' &&
                  'localOwnerKey' in value &&
                  typeof value.localOwnerKey === 'string'
                    ? value.localOwnerKey
                    : undefined,
              }
            : null;
        })
        .filter(event => event !== null)
    );
    return memoryEvents;
  } catch (error) {
    options.onReadError?.(error);
    return [];
  }
};

/** Only the recorder reads the retained history when appending; UI readers never see other owners. */
export const appendOperationalTelemetryEvent = (
  event: OperationalTelemetryEvent,
  options: {
    onReadError?: (error: unknown) => void;
    onPersistError?: (error: unknown) => void;
  } = {}
): void => {
  persistOperationalTelemetryEvents(
    [
      ...readRetainedOperationalTelemetryEvents(options),
      { ...event, localOwnerKey: getSessionOwner() },
    ],
    options
  );
};

export const clearOperationalTelemetryStore = (): void => {
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer);
    pendingPersistTimer = null;
  }
  pendingPersistErrorHandler = undefined;
  memoryEvents = [];
  if (!canUseOperationalTelemetryLocalStorage()) {
    return;
  }
  try {
    window.localStorage.removeItem(OPERATIONAL_TELEMETRY_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors on logout cleanup.
  }
};

export const readOperationalTelemetryEvents = (
  options: { onReadError?: (error: unknown) => void } = {}
): OperationalTelemetryEvent[] => {
  const owner = getSessionOwner();
  // Unattributed legacy events remain retained, but cannot establish a right to read clinical context.
  return owner
    ? readRetainedOperationalTelemetryEvents(options)
        .filter(event => event.localOwnerKey === owner)
        .map(({ localOwnerKey: _owner, ...event }) => event)
    : [];
};
