import { useLatestRef } from '@/hooks/useLatestRef';
import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { scheduleWhenIdle } from '@/shared/runtime/deferredIdleSchedule';

export type DeferredProviderComponent = React.ComponentType<{ children: ReactNode }>;

interface ValueBridgeProps<T> {
  useValue: () => T;
  onChange: (value: T) => void;
}

// Publishes a lazily loaded context provider through a sibling bridge so the
// outer provider stays mounted from render 0 without remounting the tree.
function DeferredValueBridge<T>({ useValue, onChange }: ValueBridgeProps<T>) {
  const value = useValue();
  useEffect(() => {
    onChange(value);
  }, [onChange, value]);
  return null;
}

export interface UseDeferredProviderBridgeOptions<T> {
  loader: () => Promise<DeferredProviderComponent>;
  useValue: () => T;
  idleTimeoutMs: number;
  ready?: boolean;
}

export function useDeferredProviderBridge<T>({
  loader,
  useValue,
  idleTimeoutMs,
  ready = true,
}: UseDeferredProviderBridgeOptions<T>) {
  const [Provider, setProvider] = useState<DeferredProviderComponent | null>(null);
  const [loadedValue, setLoadedValue] = useState<T | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // Zero waits for idle. Opening a control and retrying both request immediate loading.
  const [requested, setRequested] = useState(0);
  const pending = useRef<{ loader: typeof loader; result: ReturnType<typeof loader> } | null>(null);

  useEffect(() => {
    if (Provider || (!ready && !requested)) return;
    let active = true;
    const startLoad = async () => {
      let request = pending.current;
      try {
        // If an idle load has already begun, opening a control joins it.
        if (request?.loader !== loader) {
          request = { loader, result: loader() };
          pending.current = request;
        }
        const component = await request.result;
        if (active && pending.current === request) {
          setLoadFailed(false);
          setProvider(() => component);
        }
      } catch {
        if (!active || pending.current !== request) return;
        pending.current = null;
        setLoadFailed(true);
      }
    };
    const cancelIdle = requested ? undefined : scheduleWhenIdle(startLoad, idleTimeoutMs);
    if (requested) void startLoad();
    return () => {
      active = false;
      cancelIdle?.();
    };
  }, [Provider, idleTimeoutMs, requested, loader, ready]);

  const retryLoad = useCallback(() => {
    pending.current = null;
    setLoadFailed(false);
    setRequested(attempt => attempt + 1);
  }, []);

  const requestEagerLoad = useCallback(() => {
    if (pending.current) setRequested(attempt => attempt || 1);
    else retryLoad();
  }, [retryLoad]);

  const bridgeElement = useMemo(
    () =>
      Provider ? (
        <Provider>
          <DeferredValueBridge useValue={useValue} onChange={setLoadedValue} />
        </Provider>
      ) : null,
    [Provider, useValue]
  );

  return {
    loadedValue,
    loadFailed,
    requestEagerLoad,
    retryLoad,
    bridgeElement,
  };
}

// Reflect the user's last choice while loading, then hand it off once. A close
// before loading finishes must cancel a pending open, including across retries.
export function useDeferredToggle(
  requestLoad: () => void,
  apply: ((enabled: boolean) => void) | undefined
) {
  const loadedSetter = useLatestRef(apply);
  const [visible, setVisible] = useState(false);
  const pending = useRef<boolean | null>(null);
  const setPending = useCallback(
    (enabled: boolean) => {
      if (loadedSetter.current) {
        pending.current = null;
        return loadedSetter.current(enabled);
      }
      pending.current = enabled;
      setVisible(enabled);
      if (enabled) requestLoad();
    },
    [requestLoad, loadedSetter]
  );
  useEffect(() => {
    if (!apply || pending.current === null) return;
    const desired = pending.current;
    pending.current = null;
    apply(desired);
  }, [apply]);
  return [visible, setPending] as const;
}
