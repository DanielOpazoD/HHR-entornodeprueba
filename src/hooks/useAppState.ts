/**
 * useAppState Hook
 *
 * Centralizes all UI state management for the main App component.
 * Reduces complexity in App.tsx by extracting navigation, modal, and view state.
 *
 * @example
 * ```tsx
 * const appState = useAppState();
 * <Navbar currentModule={appState.currentModule} setModule={appState.setCurrentModule} />
 * ```
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useManagedTimeout } from '@/hooks/useManagedTimeout';
import type { ModuleType } from '@/constants/navigationConfig';
import {
  resolveInitialModuleFromLocation,
  shouldShowPrintButtonForModule,
  syncModuleToUrl,
} from '@/hooks/controllers/appStateNavigationController';
import { getCurrentShift } from '@/utils/clinicalDayAdmissionUtils';

export interface UseModalReturn<T = void> {
  /** Whether the modal is currently open */
  isOpen: boolean;
  /** Data passed when opening the modal (null when closed) */
  data: T | null;
  /** Open the modal, optionally with initial data */
  open: (initialData?: T) => void;
  /** Close the modal and clear data */
  close: () => void;
  /** Toggle modal state */
  toggle: () => void;
}

/**
 * Generic hook for modal state management
 *
 * @template T - Type of data to pass to the modal
 * @returns Modal state and control functions
 */
export function useModal<T = void>(): UseModalReturn<T> {
  const [isOpen, setIsOpen] = useState(false);
  const [data, setData] = useState<T | null>(null);
  const setManagedTimeout = useManagedTimeout();

  const open = useCallback((initialData?: T) => {
    setData(initialData ?? null);
    setIsOpen(true);
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
    // Delay clearing data to allow exit animations (cleared on unmount).
    setManagedTimeout(() => setData(null), 300);
  }, [setManagedTimeout]);

  const toggle = useCallback(() => {
    if (isOpen) {
      close();
    } else {
      open();
    }
  }, [isOpen, open, close]);

  return useMemo(
    () => ({
      isOpen,
      data,
      open,
      close,
      toggle,
    }),
    [isOpen, data, open, close, toggle]
  );
}

const resolveInitialModule = (): ModuleType => {
  if (typeof window === 'undefined') return 'CENSUS';
  return resolveInitialModuleFromLocation({
    pathname: window.location.pathname,
    search: window.location.search,
  });
};

export interface UseAppStateReturn {
  // Module navigation
  currentModule: ModuleType;
  setCurrentModule: (m: ModuleType) => void;

  // View modes
  censusViewMode: 'REGISTER' | 'ANALYTICS';
  setCensusViewMode: (m: 'REGISTER' | 'ANALYTICS') => void;

  // Modal states (using useModal)
  patientSearchModal: UseModalReturn;

  // Shift state (shared between views and global actions)
  selectedShift: 'day' | 'night';
  setSelectedShift: (s: 'day' | 'night') => void;

  // Derived state
  showPrintButton: boolean;

  // Bookmarks bar toggle
  showBookmarksBar: boolean;
  setShowBookmarksBar: (v: boolean) => void;
}

export interface UseAppStateOptions {
  /** Selected by the shared clinical date owner, never inferred from a stale URL. */
  date?: string;
  initialModule?: ModuleType;
  syncUrl?: boolean;
}

/**
 * Hook that manages all UI state for the main application shell
 */
export function useAppState(options: UseAppStateOptions = {}): UseAppStateReturn {
  const { initialModule, syncUrl = true, date } = options;

  // Module navigation
  const [currentModule, setCurrentModule] = useState<ModuleType>(
    () => initialModule ?? resolveInitialModule()
  );

  // View modes
  const [censusViewMode, setCensusViewMode] = useState<'REGISTER' | 'ANALYTICS'>('REGISTER');

  // Modal states using the new useModal hook
  const patientSearchModal = useModal();

  // Bookmarks bar toggle
  const [showBookmarksBar, setShowBookmarksBar] = useState(false);

  // Shift state — initialized from the Rapa Nui clinical clock (day 08:00/09:00–20:00, night otherwise).
  const [selectedShift, setSelectedShift] = useState<'day' | 'night'>(() => getCurrentShift());

  // Derived state
  const showPrintButton = shouldShowPrintButtonForModule(currentModule);

  useEffect(() => {
    if (!syncUrl) {
      return;
    }
    syncModuleToUrl({ module: currentModule, date });
  }, [currentModule, syncUrl, date]);

  return useMemo(
    () => ({
      // Module navigation
      currentModule,
      setCurrentModule,

      // View modes
      censusViewMode,
      setCensusViewMode,

      // Modals
      patientSearchModal,

      // Shift
      selectedShift,
      setSelectedShift,

      // Derived
      showPrintButton,

      // Bookmarks
      showBookmarksBar,
      setShowBookmarksBar,
    }),
    [
      currentModule,
      censusViewMode,
      patientSearchModal,
      selectedShift,
      showPrintButton,
      showBookmarksBar,
    ]
  );
}

export default useAppState;

export type UseUIStateReturn = UseAppStateReturn;
export { useAppState as useUIState };
