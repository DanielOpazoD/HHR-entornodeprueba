import { resolveScreenModule } from '@/hooks/controllers/appStateNavigationController';
import { useEffect } from 'react';
import type { ModuleType } from '@/constants/navigationConfig';

export type EventBridgeShiftType = 'day' | 'night';

export const resolveEventBridgeShift = (detail: unknown): EventBridgeShiftType | null =>
  detail === 'day' || detail === 'night' ? detail : null;

interface UseAppContentEventBridgeParams {
  setCurrentModule: (module: ModuleType) => void;
  setSelectedShift: (shift: EventBridgeShiftType) => void;
}

export const useAppContentEventBridge = ({
  setCurrentModule,
  setSelectedShift,
}: UseAppContentEventBridgeParams): void => {
  useEffect(() => {
    const handleNavigateModule = (event: Event) => {
      const module = resolveScreenModule((event as CustomEvent<unknown>).detail);
      if (module) {
        setCurrentModule(module);
      }
    };

    window.addEventListener('navigate-module', handleNavigateModule);
    return () => window.removeEventListener('navigate-module', handleNavigateModule);
  }, [setCurrentModule]);

  useEffect(() => {
    const handleSetShift = (event: Event) => {
      const shift = resolveEventBridgeShift((event as CustomEvent<unknown>).detail);
      if (shift) {
        setSelectedShift(shift);
      }
    };

    window.addEventListener('set-shift', handleSetShift);
    return () => window.removeEventListener('set-shift', handleSetShift);
  }, [setSelectedShift]);
};
