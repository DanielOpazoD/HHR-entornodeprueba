import { readConnectionFragment } from '@/shared/handoff/eloisaConnection';
import type { ModuleType } from '@/constants/navigationConfig';

export const MODULE_PATH_SEGMENTS: Record<ModuleType, string> = {
  CENSUS: 'census',
  ANALYTICS: 'statistics',
  CUDYR: 'cudyr',
  NURSING_HANDOFF: 'nursing-handoff',
  MEDICAL_HANDOFF: 'census',
  AUDIT: 'audit',
  PATIENT_MASTER_INDEX: 'patient-master-index',
  DATA_MAINTENANCE: 'data-maintenance',
  DIAGNOSTICS: 'diagnostics',
  FUNCTIONS_TELEMETRY: 'functions-telemetry',
  CONFIGURATION: 'configuration',
  LOGIN_APPEARANCE: 'login-appearance',
  DATA: 'data',
  COMMUNICATIONS: 'communications',
  ROLE_MANAGEMENT: 'role-management',
  REMINDERS: 'reminders',
  AUDIT_DOCUMENTS: 'audit-documents',
  ADMISSION_AUDIT: 'admission-audit',
};

// MEDICAL_HANDOFF grants Excel access but has no screen of its own.
export const resolveScreenModule = (value: unknown): ModuleType | null =>
  typeof value === 'string' &&
  value !== 'MEDICAL_HANDOFF' &&
  Object.hasOwn(MODULE_PATH_SEGMENTS, value)
    ? (value as ModuleType)
    : null;

const MODULE_FROM_PATH_SEGMENT = new Map<string, ModuleType>();
for (const [name, path] of Object.entries(MODULE_PATH_SEGMENTS)) {
  const screen = resolveScreenModule(name);
  if (screen) MODULE_FROM_PATH_SEGMENT.set(path, screen);
}

export const resolveModuleFromPathname = (pathname: string | undefined): ModuleType | null => {
  const pathSegment = (pathname ?? '/').replace(/^\/+|\/+$/g, '');
  if (!pathSegment) {
    return 'CENSUS';
  }

  return MODULE_FROM_PATH_SEGMENT.get(pathSegment) ?? null;
};

export const resolveInitialModuleFromLocation = ({
  pathname,
  search,
}: {
  pathname: string | undefined;
  search: string | undefined;
}): ModuleType => {
  const normalizedPath = (pathname ?? '/').replace(/^\/+|\/+$/g, '');

  if (normalizedPath) {
    const moduleFromPath = resolveModuleFromPathname(pathname);
    if (moduleFromPath) {
      return moduleFromPath;
    }
  }

  const params = new URLSearchParams(search ?? '');
  return resolveScreenModule(params.get('module')) ?? 'CENSUS';
};

const DATE_SCOPED_MODULES: readonly ModuleType[] = ['CENSUS', 'NURSING_HANDOFF', 'CUDYR'];

export const resolveSyncedModuleUrl = ({
  module,
  href,
  date,
}: {
  module: ModuleType;
  href: string;
  date?: string;
}): URL => {
  const url = new URL(href);
  url.pathname = `/${MODULE_PATH_SEGMENTS[module]}`;
  url.searchParams.delete('module');
  if (DATE_SCOPED_MODULES.includes(module)) {
    if (date) url.searchParams.set('date', date);
  } else url.searchParams.delete('date');
  return url;
};

export const syncModuleToUrl = ({ module, date }: { module: ModuleType; date?: string }): void => {
  // The census can mount before the lazy registration dialog after sign-in.
  // Leave the pending URL to that dialog until the user confirms or cancels.
  if (typeof window === 'undefined' || readConnectionFragment()) return;

  const url = resolveSyncedModuleUrl({
    module,
    href: window.location.href,
    date,
  });
  window.history.replaceState(window.history.state, '', url);
};

export const shouldShowPrintButtonForModule = (module: ModuleType): boolean =>
  module === 'CUDYR' || module === 'NURSING_HANDOFF';
