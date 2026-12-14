import { useCensusSyncProtection } from '@/hooks/useCensusSyncProtection';
/**
 * AppRouter
 * Handles module-based routing within the application.
 * Extracted from App.tsx to reduce component size.
 */

import React, { Suspense } from 'react';
import { GlobalErrorBoundary } from '@/components/shared/GlobalErrorBoundary';
import { SectionErrorBoundary } from '@/components/shared/SectionErrorBoundary';
import { ViewLoader } from '@/components/ui/ViewLoader';
import { CensusLoadingState } from '@/components/ui/CensusLoadingState';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import type { ModuleType } from '@/constants/navigationConfig';
import {
  type AppRouterShellState,
  resolveAppRouterContext,
  resolveCoreModuleRoute,
  resolveModuleReadOnly,
  resolveSimpleModuleRoute,
} from '@/app-shell/routing/appRouterController';

interface AppRouterProps {
  /** Global UI state */
  ui: UseUIStateReturn;
  /** Route state derived by the authenticated shell boundary */
  shell: AppRouterShellState;
}

/**
 * Routes to the appropriate view based on currentModule.
 * Wraps all views with ErrorBoundary and Suspense for lazy loading.
 */
export const AppRouter: React.FC<AppRouterProps> = ({ ui, shell }) => {
  const {
    selectedDay,
    selectedMonth,
    currentDateString,
    role,
    showBedManagerModal,
    onCloseBedManagerModal,
    onOpenCensusDate,
  } = shell;
  const currentModule = ui.currentModule;
  const { censusAccessProfile, visibleModules, e2eEditableOverride } =
    resolveAppRouterContext(role);
  // The census keeps its own sync controls mounted while its clinical fields are read-only.
  const syncProtected = useCensusSyncProtection();
  const resolveReadOnly = (module: ModuleType) =>
    (syncProtected && module !== 'CENSUS') ||
    resolveModuleReadOnly({
      role,
      module,
      e2eEditableOverride,
    });
  const coreRoute = resolveCoreModuleRoute(currentModule);
  const simpleRoute = resolveSimpleModuleRoute({ currentModule, role, visibleModules });

  return (
    <GlobalErrorBoundary>
      <Suspense fallback={currentModule === 'CENSUS' ? <CensusLoadingState /> : <ViewLoader />}>
        {coreRoute && (
          <SectionErrorBoundary sectionName={coreRoute.sectionName}>
            {coreRoute.render({
              ui,
              selectedDay,
              selectedMonth,
              currentDateString,
              showBedManagerModal,
              onCloseBedManagerModal,
              onOpenCensusDate,
              resolveReadOnly,
              censusAccessProfile,
              canOpenMedicalHandoff: visibleModules.includes('MEDICAL_HANDOFF'),
            })}
          </SectionErrorBoundary>
        )}
        {simpleRoute ? (
          <SectionErrorBoundary sectionName={simpleRoute.sectionName}>
            {simpleRoute.render()}
          </SectionErrorBoundary>
        ) : null}
      </Suspense>
    </GlobalErrorBoundary>
  );
};
