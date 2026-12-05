import type { ModuleType } from '@/constants/navigationConfig';
import { loadCensusRouteView } from '@/app-shell/routing/censusRouteLoader';

const preloadedModules = new Set<ModuleType>();

const MODULE_ROUTE_LOADERS: Partial<Record<ModuleType, () => Promise<unknown>>> = {
  CENSUS: loadCensusRouteView,
  NURSING_HANDOFF: () => import('@/features/handoff'),
  CUDYR: () => import('@/features/cudyr'),
  ANALYTICS: () => import('@/features/analytics/public'),
  BACKUP_FILES: () => import('@/features/backup/public'),
  AUDIT_DOCUMENTS: () => import('@/features/audit-documents'),
  REMINDERS: () => import('@/features/reminders/public'),
  ADMISSION_AUDIT: () => import('@/features/admin/admission-audit'),
  AUDIT: () => import('@/features/admin'),
  FUNCTIONS_TELEMETRY: () => import('@/features/admin'),
  CONFIGURATION: () => import('@/features/admin'),
  DATA: () => import('@/features/admin'),
  COMMUNICATIONS: () => import('@/features/admin'),
  DIAGNOSTICS: () => import('@/features/admin'),
  PATIENT_MASTER_INDEX: () => import('@/features/admin'),
  DATA_MAINTENANCE: () => import('@/features/admin'),
  ROLE_MANAGEMENT: () => import('@/features/admin'),
};

/**
 * Best-effort chunk warm-up triggered on tab hover/focus so switching modules
 * renders without flashing `<ViewLoader />` or hitting React 19's 300 ms
 * Suspense reveal throttle. Failures are silently swallowed because
 * `lazyWithRetry` handles real navigation errors and offline recovery.
 */
export const preloadModuleRoute = (module: ModuleType): void => {
  if (preloadedModules.has(module)) {
    return;
  }
  const loader = MODULE_ROUTE_LOADERS[module];
  if (!loader) {
    return;
  }
  preloadedModules.add(module);
  void loader().catch(() => {
    preloadedModules.delete(module);
  });
};

export const resetPreloadedModuleRoutesForTest = (): void => {
  preloadedModules.clear();
};
