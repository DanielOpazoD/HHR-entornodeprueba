/**
 * NavbarTabs - Main navigation tabs component
 * Clinical modules shown as tabs, utility modules in dropdown.
 */

import React from 'react';
import { ChevronDown, LayoutGrid, LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { ModuleType, NavItemConfig } from '@/constants/navigationConfig';
import { useNavbarNavigation } from '@/hooks/useNavbarNavigation';
import { useNavbarDisclosure } from './navbar/useNavbarDisclosure';

const resolveIsNavbarItemActive = (
  currentModule: ModuleType,
  itemModule: ModuleType | undefined,
  censusViewMode: 'REGISTER' | 'ANALYTICS',
  itemCensusMode: 'REGISTER' | 'ANALYTICS' | undefined
): boolean =>
  Boolean(
    itemModule &&
    (currentModule === itemModule || (itemModule === 'CENSUS' && currentModule === 'CUDYR')) &&
    (!itemCensusMode || censusViewMode === itemCensusMode)
  );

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
      'hhr-nav-tab flex shrink-0 items-center gap-2 whitespace-nowrap px-2 lg:px-4 py-1.5 duration-200 text-[13px] tracking-tight rounded-lg ring-1 ring-transparent focus-visible:outline-offset-2 focus-visible:outline-white',
      isActive
        ? 'text-white font-semibold bg-white/[0.16] ring-white/18'
        : 'text-white/85 hover:text-white hover:bg-white/[0.08] hover:ring-white/12 font-medium'
    )}
  >
    <Icon size={15} aria-hidden="true" />
    <span className="hidden lg:inline">{label}</span>
  </button>
);

// Utility modules dropdown item
interface DropdownItemProps {
  label: string;
  icon: LucideIcon;
  isActive: boolean;
  onClick: () => void;
  onPrefetch?: () => void;
  disabled?: boolean;
}

const DropdownItem: React.FC<DropdownItemProps> = ({
  label,
  icon: Icon,
  isActive,
  onClick,
  onPrefetch,
  disabled,
}) => (
  <button
    type="button"
    aria-current={isActive ? 'page' : undefined}
    onClick={onClick}
    onPointerEnter={disabled ? undefined : onPrefetch}
    onFocus={disabled ? undefined : onPrefetch}
    disabled={disabled}
    className={clsx(
      controlInteractionClass,
      'flex items-center gap-3 w-full px-4 py-2.5 text-sm font-medium focus-visible:-outline-offset-2 focus-visible:outline-slate-700',
      disabled
        ? 'text-slate-400 cursor-not-allowed'
        : isActive
          ? 'text-accent-600 bg-accent-50'
          : 'text-slate-700 hover:bg-slate-50'
    )}
  >
    <Icon size={18} aria-hidden="true" className={disabled ? 'text-slate-300' : ''} />
    <span>{label}</span>
    {disabled && <span className="ml-auto text-xs text-slate-400">(próximamente)</span>}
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
  const {
    isOpen: isUtilityMenuOpen,
    menuRef,
    triggerRef: utilityTriggerRef,
    panelId: utilityPanelId,
    toggle,
    close,
    closeAndRestoreFocus,
    onKeyDown,
    onBlur,
  } = useNavbarDisclosure(`${currentModule}:${censusViewMode}:${visibleModules.join(',')}`);

  const { clinicalTabs, utilityItems, isUtilityActive } = useNavbarNavigation(
    currentModule,
    visibleModules,
    censusViewMode
  );

  const handleItemClick = (item: NavItemConfig) => {
    if (item.actionType === 'MODULE_CHANGE') {
      if (item.module) {
        onModuleChange(item.module);
        if (item.censusMode) setCensusViewMode(item.censusMode);
      }
    }
    close();
  };

  return (
    <div className="hhr-navbar-tabs flex min-w-0 items-center gap-1">
      {/* Clinical Modules - Prominent tabs */}
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto p-1">
        {clinicalTabs.map(item => (
          <NavTab
            key={item.id}
            label={item.label}
            icon={item.icon}
            isActive={resolveIsNavbarItemActive(
              currentModule,
              item.module,
              censusViewMode,
              item.censusMode
            )}
            onClick={() => handleItemClick(item)}
            onPrefetch={
              item.module && onPrefetchModule
                ? () => onPrefetchModule(item.module as ModuleType)
                : undefined
            }
            testId={`nav-tab-${item.id}`}
          />
        ))}
      </div>

      {/* Utility Modules Dropdown - Subtle icon */}
      {utilityItems.length > 0 && (
        <div
          className="ml-1 shrink-0 sm:relative"
          ref={menuRef}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
        >
          <button
            type="button"
            ref={utilityTriggerRef}
            aria-expanded={isUtilityMenuOpen}
            aria-controls={isUtilityMenuOpen ? utilityPanelId : undefined}
            onClick={toggle}
            aria-label="Abrir módulos utilitarios"
            data-testid="navbar-utility-menu-button"
            className={clsx(
              controlInteractionClass,
              'hhr-nav-tab flex items-center justify-center gap-1.5 min-w-8 h-8 px-2 rounded-lg duration-200 focus-visible:outline-offset-2 focus-visible:outline-white',
              isUtilityActive
                ? 'bg-white/[0.16] text-white ring-1 ring-white/20 shadow-sm shadow-black/10'
                : 'text-white/85 hover:bg-white/[0.08] hover:text-white'
            )}
            title="Más módulos"
          >
            <LayoutGrid size={16} aria-hidden="true" />
            <span className="hidden md:inline text-[13px] font-medium">Más</span>
            <ChevronDown size={14} aria-hidden="true" className="hidden md:block" />
          </button>

          {/* Dropdown Menu */}
          {isUtilityMenuOpen && (
            <div
              id={utilityPanelId}
              role="group"
              aria-label="Módulos adicionales"
              tabIndex={-1}
              data-testid="navbar-utility-menu"
              className="absolute inset-x-3 top-full mt-2 bg-white rounded-xl shadow-xl ring-1 ring-black/[0.04] border border-slate-100 max-h-[calc(100vh-80px)] overflow-y-auto z-50 sm:inset-x-auto sm:right-0 sm:w-56"
            >
              <div className="py-1">
                {utilityItems.map(item => (
                  <DropdownItem
                    key={item.id}
                    label={item.label}
                    icon={item.icon}
                    isActive={resolveIsNavbarItemActive(
                      currentModule,
                      item.module,
                      censusViewMode,
                      item.censusMode
                    )}
                    onClick={() => {
                      handleItemClick(item);
                      closeAndRestoreFocus();
                    }}
                    onPrefetch={
                      item.module && onPrefetchModule
                        ? () => onPrefetchModule(item.module as ModuleType)
                        : undefined
                    }
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
