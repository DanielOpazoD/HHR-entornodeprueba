import type { ModuleType } from '@/constants/navigationConfig';

const ADMIN_MAINTENANCE_MODULES = new Set<ModuleType>([
  'ADMISSION_AUDIT',
  'DATA_MAINTENANCE',
  'DIAGNOSTICS',
  'PATIENT_MASTER_INDEX',
  'REMINDERS',
]);

export const canAccessSpecialAppModuleRoute = ({
  module,
  isAuditAllowed,
  canUseAdminMaintenance,
  allowRoleManagementBootstrap,
}: {
  module: ModuleType;
  isAuditAllowed: boolean;
  canUseAdminMaintenance: boolean;
  allowRoleManagementBootstrap: boolean;
}): boolean | null => {
  if (module === 'AUDIT') {
    return isAuditAllowed;
  }

  if (module === 'ROLE_MANAGEMENT') {
    return canUseAdminMaintenance || allowRoleManagementBootstrap;
  }

  if (ADMIN_MAINTENANCE_MODULES.has(module)) {
    return canUseAdminMaintenance;
  }

  return null;
};
