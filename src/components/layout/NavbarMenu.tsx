/**
 * NavbarMenu - Hospital Hanga Roa brand home button.
 * Returns directly to the daily census; clinical tools live under the census «⋯» menu and
 * administrative/management views live inside the unified «Administración» workspace.
 */

import React from 'react';
import type { ModuleType } from '@/constants/navigationConfig';

interface NavbarMenuProps {
  currentModule: ModuleType;
  setModule: (mod: ModuleType) => void;
}

export const NavbarMenu: React.FC<NavbarMenuProps> = ({ currentModule, setModule }) => (
  <div className="relative shrink-0">
    <button
      type="button"
      data-testid="navbar-brand-trigger"
      onClick={() => {
        if (currentModule !== 'CENSUS') {
          React.startTransition(() => {
            setModule('CENSUS');
          });
        }
      }}
      title="Ir al Censo Diario"
      className="hhr-navbar-brand flex items-center gap-2 rounded-lg px-1.5 py-0.5 transition-colors duration-150 hover:bg-white/[0.08] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:px-2"
    >
      <div className="rounded-lg bg-white/[0.1] p-1 ring-1 ring-white/[0.08]">
        <img src="/images/logos/logo_HHR.svg" alt="HHR" className="h-6 w-6 object-contain" />
      </div>
      <span className="sr-only font-display font-semibold leading-tight tracking-tight text-white/95 xl:not-sr-only xl:text-[13px]">
        Hospital Hanga Roa
      </span>
    </button>
  </div>
);
