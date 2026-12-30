/**
 * NavbarTabs - Main navigation tabs component.
 * Renders clinical tabs (Censo Diario, Entrega Turno Enfermería) and, for admin only, the single
 * entry into the unified «Administración» workspace.
 */

import React from 'react';
import { LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { isAdminWorkspaceModule, ModuleType, NavItemConfig } from '@/constants/navigationConfig';
import { useNavbarNavigation } from '@/hooks/useNavbarNavigation';

const resolveIsNavbarItemActive = (
  currentModule: ModuleType,
  item: NavItemConfig,
  censusViewMode: 'REGISTER' | 'ANALYTICS'
): boolean => {
  if (item.isAdminWorkspace) {
    return isAdminWorkspaceModule(currentModule);
  }
  const itemModule = item.module;
  return Boolean(
    itemModule &&
    (currentModule === itemModule ||
      (itemModule === 'CENSUS' &&
        (currentModule === 'CUDYR' || currentModule === 'AUDIT_DOCUMENTS'))) &&
    (!item.censusMode || censusViewMode === item.censusMode)
  );
};

const controlInteractionClass =
  'transition-colors focus-visible:outline focus-visible:outline-2 motion-reduce:transition-none';

interface NavTabProps {
  label: string;
  icon: LucideIcon;
  isActive: boolean;
  onClick: () => void;
  onPrefetch?: () => void;
  testId?: string;
}

const NavTab: React.FC<NavTabProps> = ({
  label,
  icon: Icon,
  isActive,
  onClick,
  onPrefetch,
  testId,
}) => (
  <button
    type="button"
    aria-current={isActive ? 'page' : undefined}
    onClick={onClick}
    onPointerEnter={onPrefetch}
    onFocus={onPrefetch}
    data-testid={testId}
    aria-label={label}
    title={label}
    className={clsx(
      controlInteractionClass,
      'hhr-nav-tab flex shrink-0 items-center gap-1.5 xl:gap-2 whitespace-nowrap px-2 xl:px-4 py-1.5 duration-200 tracking-tight ring-1 ring-transparent focus-visible:outline-offset-2 focus-visible:outline-white',
      isActive
        ? 'text-white font-semibold bg-white/[0.16] ring-white/18'
        : 'text-white/85 hover:text-white hover:bg-white/[0.08] hover:ring-white/12 font-medium'
    )}
  >
    <Icon size={15} aria-hidden="true" />
    <span className="hidden lg:inline">{label}</span>
  </button>
);

interface NavbarTabsProps {
  currentModule: ModuleType;
  onModuleChange: (mod: ModuleType) => void;
  visibleModules: readonly ModuleType[];
  censusViewMode: 'REGISTER' | 'ANALYTICS';
  setCensusViewMode: (mode: 'REGISTER' | 'ANALYTICS') => void;
  onPrefetchModule?: (mod: ModuleType) => void;
}

export const NavbarTabs: React.FC<NavbarTabsProps> = ({
  currentModule,
  onModuleChange,
  visibleModules,
  censusViewMode,
  setCensusViewMode,
  onPrefetchModule,
}) => {
  const { clinicalTabs } = useNavbarNavigation(currentModule, visibleModules, censusViewMode);

  const handleItemClick = (item: NavItemConfig) => {
    if (item.actionType === 'MODULE_CHANGE' && item.module) {
      onModuleChange(item.module);
      if (item.censusMode) setCensusViewMode(item.censusMode);
    }
  };

  return (
    <div className="hhr-navbar-tabs flex min-w-0 items-center gap-1">
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto p-1">
        {clinicalTabs.map(item => (
          <NavTab
            key={item.id}
            label={item.label}
            icon={item.icon}
            isActive={resolveIsNavbarItemActive(currentModule, item, censusViewMode)}
            onClick={() => handleItemClick(item)}
            onPrefetch={
              item.module && onPrefetchModule
                ? () => {
                    onPrefetchModule(item.module as ModuleType);
                    if (item.isAdminWorkspace) {
                      onPrefetchModule('CONFIGURATION');
                    }
                  }
                : undefined
            }
            testId={`nav-tab-${item.id}`}
          />
        ))}
      </div>
    </div>
  );
};
