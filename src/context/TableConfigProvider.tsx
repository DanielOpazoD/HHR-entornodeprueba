/**
 * TableConfigProvider
 * Firestore-backed runtime provider for census table column widths and margins.
 * Loaded asynchronously through `DeferredTableConfigProvider` so its storage
 * runtime stays in its own precached chunk outside `app-authenticated-shell`.
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  getDefaultConfig,
  getInitialTableConfig,
  type TableColumnConfig,
  type TableConfig,
} from '@/services/storage/tableConfigDefaults';
import { isRemoteTableConfigDisabled } from '@/shared/runtime/localRuntimeOverrides';
import {
  loadTableConfig,
  saveTableConfig,
  setFirestoreEnabled as setTableConfigFirestoreEnabled,
  subscribeToTableConfig,
} from '@/services/storage/tableConfigService';
import { useAuth } from './AuthContext';
import { tableConfigLogger } from '@/services/storage/storageLoggers';
import { TableConfigContext, type TableConfigContextType } from './TableConfigContext';

export const TableConfigProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { remoteSyncStatus } = useAuth();
  const [{ config, pending }, setView] = useState(() => ({
    config: getInitialTableConfig(),
    pending: false,
  }));
  const [isEditMode, setEditMode] = useState(false);
  const [hasRemoteConfigSnapshot, setHasRemoteConfigSnapshot] = useState(false);
  const remoteTableConfigDisabled = isRemoteTableConfigDisabled();

  const remoteEnabled = remoteSyncStatus === 'ready' && !remoteTableConfigDisabled;
  const localUpdateRef = useRef(false);
  const receiveConfig = useCallback((next: TableConfig) => {
    if (!localUpdateRef.current)
      setView(current => (current.pending ? current : { config: next, pending: false }));
    localUpdateRef.current = false;
    setHasRemoteConfigSnapshot(true);
  }, []);

  useEffect(() => {
    setTableConfigFirestoreEnabled(remoteEnabled);
    if (!remoteEnabled) return;
    let cancelled = false;
    void loadTableConfig()
      .then(loadedConfig => {
        if (!cancelled) receiveConfig(loadedConfig);
      })
      .catch(error => {
        if (cancelled) return;
        tableConfigLogger.error('Failed to load table config', error);
        setHasRemoteConfigSnapshot(true);
      });

    return () => {
      cancelled = true;
    };
  }, [remoteEnabled, receiveConfig]);

  useEffect(() => {
    if (!remoteEnabled || !isEditMode) return;
    return subscribeToTableConfig(receiveConfig);
  }, [remoteEnabled, isEditMode, receiveConfig]);

  // Only debounce committed edits. Reset, import and unmount cancel an older resize.
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => {
      localUpdateRef.current = true;
      setView(current => (current.config === config ? { config, pending: false } : current));
      saveTableConfig(config).catch(error => {
        localUpdateRef.current = false;
        tableConfigLogger.error('Failed to persist table config from debounce', error);
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [config, pending]);

  const edit = useCallback(
    (update: (base: TableConfig) => TableConfig) => {
      setView(current => ({
        config: update(remoteSyncStatus === 'ready' ? current.config : getDefaultConfig()),
        pending: true,
      }));
    },
    [remoteSyncStatus]
  );

  const updateColumnWidth = useCallback(
    (column: keyof TableColumnConfig, width: number) => {
      edit(base => ({
        ...base,
        columns: { ...base.columns, [column]: Math.max(24, Math.min(400, width)) },
      }));
    },
    [edit]
  );
  const updatePageMargin = useCallback(
    (margin: number) => {
      edit(base => ({ ...base, pageMargin: Math.max(0, Math.min(64, margin)) }));
    },
    [edit]
  );

  const setNursingScalesVisible = useCallback(
    async (visible: boolean): Promise<void> => {
      const previousConfig = config;
      const nextConfig: TableConfig = { ...config, nursingScalesVisible: visible };
      localUpdateRef.current = true;
      setView({ config: nextConfig, pending: false });
      try {
        await saveTableConfig(nextConfig);
      } catch (error) {
        localUpdateRef.current = false;
        setView(current =>
          current.config === nextConfig ? { config: previousConfig, pending: false } : current
        );
        tableConfigLogger.error('Failed to persist nursing scales visibility', error);
        throw error;
      }
    },
    [config]
  );

  // Column reset only affects layout dimensions; global clinical toggles (e.g. nursing scales) stay intact.
  const resetToDefaults = useCallback(() => {
    const defaults = getDefaultConfig();
    const newConfig: TableConfig =
      config.nursingScalesVisible !== undefined
        ? { ...defaults, nursingScalesVisible: config.nursingScalesVisible }
        : defaults;
    setView({ config: newConfig, pending: false });
    saveTableConfig(newConfig).catch(error => {
      tableConfigLogger.error('Failed to reset table config to defaults', error);
    });
  }, [config.nursingScalesVisible]);

  const exportConfig = useCallback(() => {
    void import('@/services/storage/tableConfigTransfer')
      .then(({ exportTableConfig }) => exportTableConfig(config))
      .catch(error => {
        tableConfigLogger.error('Failed to export config', error);
      });
  }, [config]);

  const handleImportConfig = useCallback(
    async (file: File) => {
      try {
        const { importTableConfig } = await import('@/services/storage/tableConfigTransfer');
        const importedConfig = await importTableConfig(file);
        const mergedConfig: TableConfig =
          importedConfig.nursingScalesVisible === undefined &&
          config.nursingScalesVisible !== undefined
            ? { ...importedConfig, nursingScalesVisible: config.nursingScalesVisible }
            : importedConfig;
        setView({ config: mergedConfig, pending: false });
        await saveTableConfig(mergedConfig);
      } catch (error) {
        tableConfigLogger.error('Failed to import config', error);
        throw error;
      }
    },
    [config.nursingScalesVisible]
  );

  const defaultConfig = useMemo(() => getDefaultConfig(), []);
  const visibleConfig =
    remoteSyncStatus === 'ready' || remoteSyncStatus === 'bootstrapping' ? config : defaultConfig;
  const isLoading =
    !remoteTableConfigDisabled &&
    (remoteSyncStatus === 'bootstrapping' ||
      (remoteSyncStatus === 'ready' && !hasRemoteConfigSnapshot));

  const contextValue = useMemo<TableConfigContextType>(
    () => ({
      config: visibleConfig,
      isEditMode,
      isLoading,
      setEditMode,
      updateColumnWidth,
      updatePageMargin,
      setNursingScalesVisible,
      resetToDefaults,
      exportConfig,
      importConfig: handleImportConfig,
    }),
    [
      visibleConfig,
      isEditMode,
      isLoading,
      setEditMode,
      updateColumnWidth,
      updatePageMargin,
      setNursingScalesVisible,
      resetToDefaults,
      exportConfig,
      handleImportConfig,
    ]
  );

  return <TableConfigContext.Provider value={contextValue}>{children}</TableConfigContext.Provider>;
};
