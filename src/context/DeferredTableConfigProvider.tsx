/**
 * DeferredTableConfigProvider
 * Publishes `TableConfigContext` immediately on first render with the last-known
 * local widths (zero first-paint width shift and no child remount), while loading
 * `TableConfigProvider` and its Firestore subscription in a separate precached chunk
 * outside `app-authenticated-shell`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  getDefaultConfig,
  getInitialTableConfig,
  type TableConfig,
} from '@/services/storage/tableConfigDefaults';
import { isRemoteTableConfigDisabled } from '@/shared/runtime/localRuntimeOverrides';
import { useAuth } from './AuthContext';
import {
  TableConfigContext,
  useTableConfig,
  type TableConfigContextType,
} from './TableConfigContext';
import {
  useDeferredProviderBridge,
  type DeferredProviderComponent,
} from './useDeferredProviderBridge';

export type TableConfigProviderComponent = DeferredProviderComponent;

const TABLE_CONFIG_IDLE_TIMEOUT_MS = 500;
const noop = () => undefined;
const rejectedImport = () => Promise.reject(new Error('Configuración de tabla aún cargando.'));

export const loadTableConfigProvider = async (): Promise<TableConfigProviderComponent> => {
  const module = await import('@/context/TableConfigProvider');
  return module.TableConfigProvider;
};

interface DeferredTableConfigProviderProps {
  children: ReactNode;
  loader?: () => Promise<TableConfigProviderComponent>;
  /** Wait until initial census data has painted before subscribing to remote widths. Defaults to true. */
  ready?: boolean;
}

export const DeferredTableConfigProvider: React.FC<DeferredTableConfigProviderProps> = ({
  children,
  loader = loadTableConfigProvider,
  ready = true,
}) => {
  const { remoteSyncStatus } = useAuth();
  const { loadedValue, loadFailed, requestEagerLoad, bridgeElement } =
    useDeferredProviderBridge<TableConfigContextType>({
      loader,
      useValue: useTableConfig,
      idleTimeoutMs: TABLE_CONFIG_IDLE_TIMEOUT_MS,
      ready,
    });
  const [initialConfig] = useState<TableConfig>(getInitialTableConfig);
  const [pendingEditMode, setPendingEditMode] = useState(false);
  const pendingEditModeRef = useRef<boolean | null>(null);
  const remoteTableConfigDisabled = isRemoteTableConfigDisabled();

  useEffect(() => {
    if (!loadedValue) return;
    if (pendingEditModeRef.current !== null) {
      const desired = pendingEditModeRef.current;
      pendingEditModeRef.current = null;
      loadedValue.setEditMode(desired);
    }
  }, [loadedValue]);

  const setDeferredEditMode = useCallback(
    (enabled: boolean) => {
      pendingEditModeRef.current = enabled;
      setPendingEditMode(enabled);
      if (enabled) requestEagerLoad();
    },
    [requestEagerLoad]
  );

  const defaultConfig = useMemo(() => getDefaultConfig(), []);
  const visibleFallbackConfig =
    remoteSyncStatus === 'ready' || remoteSyncStatus === 'bootstrapping'
      ? initialConfig
      : defaultConfig;
  const fallbackLoading =
    !loadFailed &&
    !remoteTableConfigDisabled &&
    (remoteSyncStatus === 'bootstrapping' || remoteSyncStatus === 'ready');

  const fallbackValue = useMemo<TableConfigContextType>(
    () => ({
      config: visibleFallbackConfig,
      isEditMode: pendingEditMode,
      isLoading: fallbackLoading,
      setEditMode: setDeferredEditMode,
      updateColumnWidth: noop,
      updatePageMargin: noop,
      resetToDefaults: noop,
      exportConfig: noop,
      importConfig: rejectedImport,
    }),
    [fallbackLoading, pendingEditMode, setDeferredEditMode, visibleFallbackConfig]
  );

  return (
    <TableConfigContext.Provider value={loadedValue ?? fallbackValue}>
      {bridgeElement}
      {children}
    </TableConfigContext.Provider>
  );
};
