import React, { useEffect } from 'react';
import type { ModuleType } from '@/constants/navigationConfig';
import type { AuthContextType } from '@/context/AuthContext';
import { resolveScreenModule } from '@/hooks/controllers/appStateNavigationController';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import { sanitizeAppModuleForRole } from '@/shared/access/operationalAccessPolicy';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';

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

interface UseAppContentShellEffectsParams {
  role: AuthContextType['role'];
  currentModule: UseUIStateReturn['currentModule'];
  setCurrentModule: UseUIStateReturn['setCurrentModule'];
  setSelectedShift: UseUIStateReturn['setSelectedShift'];
}

export const useAppContentShellEffects = ({
  role,
  currentModule,
  setCurrentModule,
  setSelectedShift,
}: UseAppContentShellEffectsParams): void => {
  const appShellTelemetryRecordedRef = React.useRef(false);

  useAppContentEventBridge({
    setCurrentModule,
    setSelectedShift,
  });

  React.useEffect(() => {
    const sanitizedModule = sanitizeAppModuleForRole(role, currentModule);
    if (sanitizedModule !== currentModule) {
      setCurrentModule(sanitizedModule);
    }
  }, [currentModule, role, setCurrentModule]);

  React.useEffect(() => {
    if (appShellTelemetryRecordedRef.current) {
      return;
    }

    recordOperationalTelemetry(
      {
        category: 'daily_record',
        operation: 'app_shell_ready',
        status: 'success',
        context: {
          module: currentModule,
          role: role || 'viewer',
        },
      },
      {
        allowSuccess: true,
      }
    );
    appShellTelemetryRecordedRef.current = true;
  }, [currentModule, role]);
};
