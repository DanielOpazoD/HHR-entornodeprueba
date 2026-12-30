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
import { AdminWorkspaceLayout } from '@/app-shell/routing/LazyViews';
import { preloadModuleRoute } from '@/app-shell/routing/moduleRoutePreloader';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import { isAdminWorkspaceModule, type ModuleType } from '@/constants/navigationConfig';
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
 * Wraps administrative & management modules inside the unified AdminWorkspaceLayout while
 * keeping clinical modules (Censo, CUDYR, Entrega Enfermería, Documentos para auditoría) standalone.
 */
export const AppRouter: React.FC<AppRouterProps> = ({ ui, shell }) => {
  const { selectedDay, selectedMonth, currentDateString, role, onOpenCensusDate } = shell;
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

  const content = (
    <>
      {coreRoute && (
        <SectionErrorBoundary sectionName={coreRoute.sectionName}>
          {coreRoute.render({
            ui,
            selectedDay,
            selectedMonth,
            currentDateString,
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
    </>
  );

  const hasRenderableRoute = Boolean(coreRoute || simpleRoute);
  const renderInAdminWorkspace = hasRenderableRoute && isAdminWorkspaceModule(currentModule);

  return (
    <GlobalErrorBoundary>
      <Suspense fallback={currentModule === 'CENSUS' ? <CensusLoadingState /> : <ViewLoader />}>
        {renderInAdminWorkspace ? (
          <AdminWorkspaceLayout
            currentModule={currentModule}
            visibleModules={visibleModules}
            onSelectModule={ui.setCurrentModule}
            onPrefetchModule={preloadModuleRoute}
          >
            <Suspense fallback={<ViewLoader />}>{content}</Suspense>
          </AdminWorkspaceLayout>
        ) : (
          content
        )}
      </Suspense>
    </GlobalErrorBoundary>
  );
};
