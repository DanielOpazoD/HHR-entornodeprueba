import { useMemo } from 'react';
import { useAuth } from '@/context/AuthContext';
import { NAVIGATION_CONFIG, ModuleType, NavItemConfig } from '@/constants/navigationConfig';
import {
  canAccessAppModuleRoute,
  canUseAdminMaintenanceActions,
} from '@/shared/access/operationalAccessPolicy';

const system = NAVIGATION_CONFIG.filter(item => item.isSystem && !item.isUtility);
const clinical = NAVIGATION_CONFIG.filter(item => !item.isSystem && !item.isUtility);
const utilities = NAVIGATION_CONFIG.filter(item => item.isUtility);

const useVisibleItems = (items: NavItemConfig[], visibleModules: readonly ModuleType[]) => {
  const { role } = useAuth();
  return useMemo(() => {
    const admin = canUseAdminMaintenanceActions(role);
    return items.filter(item => {
      if (item.adminOnly && !admin) return false;
      if (role && item.excludeFromRoles?.includes(role)) return false;
      if (item.requiredModule && !visibleModules.includes(item.requiredModule)) return false;
      return !item.module || canAccessAppModuleRoute({ role, module: item.module, visibleModules });
    });
  }, [items, role, visibleModules]);
};

export const useSystemItems = (visibleModules: readonly ModuleType[]) =>
  useVisibleItems(system, visibleModules);

export const useNavbarNavigation = (
  currentModule: ModuleType,
  visibleModules: readonly ModuleType[],
  censusViewMode: 'REGISTER' | 'ANALYTICS'
) => {
  const clinicalTabs = useVisibleItems(clinical, visibleModules);
  const utilityItems = useVisibleItems(utilities, visibleModules);
  const isUtilityActive = utilityItems.some(
    item =>
      item.module === currentModule && (!item.censusMode || censusViewMode === item.censusMode)
  );
  return { clinicalTabs, utilityItems, isUtilityActive };
};
