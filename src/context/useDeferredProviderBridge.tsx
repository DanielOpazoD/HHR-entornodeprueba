import React, { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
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
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [eagerRequested, setEagerRequested] = useState(false);

  useEffect(() => {
    if (Provider || (!ready && !eagerRequested)) return undefined;
    let active = true;
    const startLoad = () => {
      void loader()
        .then(component => {
          if (!active) return;
          setLoadFailed(false);
          setProvider(() => component);
        })
        .catch(() => {
          if (active) setLoadFailed(true);
        });
    };
    if (eagerRequested || loadAttempt > 0) {
      startLoad();
      return () => {
        active = false;
      };
    }
    const cancelIdle = scheduleWhenIdle(startLoad, idleTimeoutMs);
    return () => {
      active = false;
      cancelIdle();
    };
  }, [Provider, eagerRequested, idleTimeoutMs, loadAttempt, loader, ready]);

  const requestEagerLoad = useCallback(() => {
    setEagerRequested(true);
  }, []);

  const retryLoad = useCallback(() => {
    setLoadFailed(false);
    setEagerRequested(true);
    setLoadAttempt(attempt => attempt + 1);
  }, []);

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
