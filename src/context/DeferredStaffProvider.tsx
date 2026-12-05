/**
 * DeferredStaffProvider
 * Publishes `StaffContext` immediately on first render without remounting children,
 * while loading the catalog runtime (`StaffProvider`) asynchronously in its own
 * precached offline chunk outside `app-authenticated-shell`.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StaffContext, useStaffContext, type StaffContextType } from './StaffContext';
import type { EloisaStaffIdentity } from '@/services/staff/eloisaStaffIdentity';
import type { ProfessionalCatalogItem } from '@/types/domain/professionals';
import {
  useDeferredProviderBridge,
  type DeferredProviderComponent,
} from './useDeferredProviderBridge';

export type StaffProviderComponent = DeferredProviderComponent;

const STAFF_PROVIDER_IDLE_TIMEOUT_MS = 400;
const EMPTY_NAMES: string[] = [];
const EMPTY_PROFESSIONALS: ProfessionalCatalogItem[] = [];
const EMPTY_IDENTITIES: EloisaStaffIdentity[] = [];
const noop = () => undefined;

export const loadStaffProvider = async (): Promise<StaffProviderComponent> => {
  const module = await import('@/context/StaffProvider');
  return module.StaffProvider;
};

interface DeferredStaffProviderProps {
  children: ReactNode;
  loader?: () => Promise<StaffProviderComponent>;
  /** Wait until initial census data has painted before loading staff catalogs. Defaults to true. */
  ready?: boolean;
}

export const DeferredStaffProvider: React.FC<DeferredStaffProviderProps> = ({
  children,
  loader = loadStaffProvider,
  ready = true,
}) => {
  const { loadedValue, loadFailed, requestEagerLoad, retryLoad, bridgeElement } =
    useDeferredProviderBridge<StaffContextType>({
      loader,
      useValue: useStaffContext,
      idleTimeoutMs: STAFF_PROVIDER_IDLE_TIMEOUT_MS,
      ready,
    });

  const [pendingShowNurseManager, setPendingShowNurseManager] = useState(false);
  const [pendingShowTensManager, setPendingShowTensManager] = useState(false);
  const pendingNurseManagerRef = useRef<boolean | null>(null);
  const pendingTensManagerRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (!loadedValue) return;
    if (pendingNurseManagerRef.current !== null) {
      const desired = pendingNurseManagerRef.current;
      pendingNurseManagerRef.current = null;
      loadedValue.setShowNurseManager(desired);
    }
    if (pendingTensManagerRef.current !== null) {
      const desired = pendingTensManagerRef.current;
      pendingTensManagerRef.current = null;
      loadedValue.setShowTensManager(desired);
    }
  }, [loadedValue]);

  const setDeferredShowNurseManager = useCallback(
    (show: boolean) => {
      pendingNurseManagerRef.current = show;
      setPendingShowNurseManager(show);
      if (show) requestEagerLoad();
    },
    [requestEagerLoad]
  );

  const setDeferredShowTensManager = useCallback(
    (show: boolean) => {
      pendingTensManagerRef.current = show;
      setPendingShowTensManager(show);
      if (show) requestEagerLoad();
    },
    [requestEagerLoad]
  );

  const fallbackValue = useMemo<StaffContextType>(
    () => ({
      staffIdentities: EMPTY_IDENTITIES,
      nursesList: EMPTY_NAMES,
      setNursesList: noop,
      nursesLoading: !loadFailed,
      nursesCatalogUnavailable: loadFailed,
      retryNursesCatalog: retryLoad,
      tensList: EMPTY_NAMES,
      setTensList: noop,
      tensLoading: !loadFailed,
      tensCatalogUnavailable: loadFailed,
      retryTensCatalog: retryLoad,
      professionalsCatalog: EMPTY_PROFESSIONALS,
      setProfessionalsCatalog: noop,
      professionalsLoading: !loadFailed,
      showNurseManager: pendingShowNurseManager,
      setShowNurseManager: setDeferredShowNurseManager,
      showTensManager: pendingShowTensManager,
      setShowTensManager: setDeferredShowTensManager,
    }),
    [
      loadFailed,
      pendingShowNurseManager,
      pendingShowTensManager,
      retryLoad,
      setDeferredShowNurseManager,
      setDeferredShowTensManager,
    ]
  );

  return (
    <StaffContext.Provider value={loadedValue ?? fallbackValue}>
      {bridgeElement}
      {children}
    </StaffContext.Provider>
  );
};
