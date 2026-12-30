/**
 * NavbarMenu - Brand dropdown menu component
 * Extracted from Navbar.tsx for better maintainability.
 */

import React from 'react';
import { Activity, ChevronDown, FileImage, FileUp, QrCode } from 'lucide-react';
import clsx from 'clsx';
import { ModuleType, NavItemConfig } from '@/constants/navigationConfig';
import { useSystemItems } from '@/hooks/useNavbarNavigation';
import { NavbarDropdown, NavbarMenuItem } from './navbar/NavbarDropdown';
import { useNavbarDisclosure } from './navbar/useNavbarDisclosure';
import { useAuth } from '@/context/AuthContext';
import {
  canConfigurePrescriptions,
  canViewPrescriptions,
} from '@/shared/access/operationalAccessPolicy';

interface NavbarMenuProps {
  // Module actions
  currentModule: ModuleType;
  setModule: (mod: ModuleType) => void;
  visibleModules: readonly ModuleType[];
  onPrefetchModule?: (mod: ModuleType) => void;
  onOpenIcu?: () => void;
}

export const NavbarMenu: React.FC<NavbarMenuProps> = ({
  currentModule,
  setModule,
  visibleModules,
  onPrefetchModule,
  onOpenIcu,
}) => {
  const { isOpen, menuRef, triggerRef, panelId, toggle, close, onKeyDown, onBlur } =
    useNavbarDisclosure(currentModule);
  const auth = useAuth();
  const canSeePrescriptionsVisor = canViewPrescriptions(auth.role);
  const canSeePrescriptionsConfig = canConfigurePrescriptions(auth.role);

  const systemItems = useSystemItems(visibleModules);
  const hasPrescriptionLinks = canSeePrescriptionsVisor || canSeePrescriptionsConfig;
  const hasClinicalShortcuts = Boolean(onOpenIcu) || hasPrescriptionLinks;
  const hasMenuItems = systemItems.length > 0 || hasClinicalShortcuts;

  const handleItemClick = (item: NavItemConfig) => {
    if (item.actionType === 'MODULE_CHANGE' && item.module) {
      const targetModule = item.module;
      React.startTransition(() => {
        setModule(targetModule);
      });
    }

    close();
  };

  return (
    <div className="relative shrink-0" ref={menuRef} onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={triggerRef}
        type="button"
        data-testid="navbar-brand-trigger"
        onClick={hasMenuItems ? toggle : undefined}
        aria-controls={isOpen && hasMenuItems ? panelId : undefined}
        aria-expanded={hasMenuItems ? isOpen : undefined}
        className={clsx(
          'hhr-navbar-brand flex items-center gap-2 py-0.5 px-1.5 sm:px-2 rounded-lg transition-colors duration-150',
          hasMenuItems ? 'hover:bg-white/[0.08]' : 'cursor-default'
        )}
      >
        <div className="bg-white/[0.1] p-1 rounded-lg ring-1 ring-white/[0.08]">
          <img src="/images/logos/logo_HHR.svg" alt="HHR" className="w-6 h-6 object-contain" />
        </div>
        <span className="sr-only xl:not-sr-only xl:text-[13px] font-display font-semibold leading-tight tracking-tight text-white/95">
          Hospital Hanga Roa
        </span>
        {hasMenuItems && (
          <ChevronDown
            size={16}
            className={clsx(
              'hidden sm:block text-white/30 transition-transform ml-1',
              isOpen && 'rotate-180'
            )}
          />
        )}
      </button>

      {isOpen && hasMenuItems && (
        <>
          {/* Backdrop */}
          <div className="fixed inset-0 z-40" onClick={close} />

          {/* Menu */}
          <NavbarDropdown id={panelId} aria-label="Hospital Hanga Roa" className="left-0 w-[17rem]">
            {systemItems.map(item => (
              <NavbarMenuItem
                key={item.id}
                icon={item.icon}
                label={item.label}
                isActive={currentModule === item.module}
                onClick={() => handleItemClick(item)}
                onPrefetch={
                  item.module && onPrefetchModule
                    ? () => onPrefetchModule(item.module as ModuleType)
                    : undefined
                }
              />
            ))}
            {hasClinicalShortcuts && (
              <>
                {systemItems.length > 0 && <div className="mx-2.5 my-1 h-px bg-slate-200" />}
                {onOpenIcu && (
                  <NavbarMenuItem
                    icon={Activity}
                    label="Calculadoras y apoyo UCI"
                    onClick={() => {
                      close();
                      onOpenIcu();
                    }}
                  />
                )}
                {canSeePrescriptionsVisor && (
                  <NavbarMenuItem
                    icon={FileUp}
                    label="Documentos — Pendientes Eloísa"
                    href="/documentos/pendientes"
                    onClick={close}
                  />
                )}
                {canSeePrescriptionsVisor && (
                  <NavbarMenuItem
                    icon={FileImage}
                    label="Recetas — Visor"
                    href="/recetas/visor"
                    onClick={close}
                  />
                )}
                {canSeePrescriptionsConfig && (
                  <NavbarMenuItem
                    icon={QrCode}
                    label="Recetas — Configuración (QR/PIN)"
                    href="/admin/recetas-config"
                    onClick={close}
                  />
                )}
              </>
            )}
          </NavbarDropdown>
        </>
      )}
    </div>
  );
};
