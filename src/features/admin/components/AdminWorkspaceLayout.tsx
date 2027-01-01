import React from 'react';
import clsx from 'clsx';
import {
  Activity,
  BarChart3,
  BellRing,
  ClipboardCheck,
  Database,
  Image as ImageIcon,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { ModuleType } from '@/constants/navigationConfig';

interface WorkspaceSection {
  id: string;
  label: string;
  icon: LucideIcon;
  module: ModuleType;
  matches: readonly ModuleType[];
}

interface WorkspaceGroup {
  id: string;
  label: string;
  sections: readonly WorkspaceSection[];
}

const WORKSPACE_GROUPS: readonly WorkspaceGroup[] = [
  {
    id: 'management',
    label: 'Gestión clínica',
    sections: [
      {
        id: 'analytics',
        label: 'Estadísticas',
        icon: BarChart3,
        module: 'ANALYTICS',
        matches: ['ANALYTICS'],
      },
      {
        id: 'admission-audit',
        label: 'Ingresos médicos',
        icon: ClipboardCheck,
        module: 'ADMISSION_AUDIT',
        matches: ['ADMISSION_AUDIT'],
      },
      {
        id: 'reminders',
        label: 'Avisos al personal',
        icon: BellRing,
        module: 'REMINDERS',
        matches: ['REMINDERS', 'COMMUNICATIONS'],
      },
    ],
  },
  {
    id: 'control',
    label: 'Control y auditoría',
    sections: [
      {
        id: 'audit',
        label: 'Auditoría clínica',
        icon: ShieldCheck,
        module: 'AUDIT',
        matches: ['AUDIT'],
      },
      {
        id: 'diagnostics',
        label: 'Observabilidad',
        icon: Activity,
        module: 'DIAGNOSTICS',
        matches: ['DIAGNOSTICS', 'FUNCTIONS_TELEMETRY'],
      },
    ],
  },
  {
    id: 'settings',
    label: 'Configuración',
    sections: [
      {
        id: 'configuration',
        label: 'Censo y clínica',
        icon: SlidersHorizontal,
        module: 'CONFIGURATION',
        matches: ['CONFIGURATION'],
      },
      {
        id: 'login-appearance',
        label: 'Inicio de sesión',
        icon: ImageIcon,
        module: 'LOGIN_APPEARANCE',
        matches: ['LOGIN_APPEARANCE'],
      },
      {
        id: 'roles',
        label: 'Usuarios y permisos',
        icon: Users,
        module: 'ROLE_MANAGEMENT',
        matches: ['ROLE_MANAGEMENT'],
      },
    ],
  },
  {
    id: 'data',
    label: 'Datos',
    sections: [
      {
        id: 'data',
        label: 'Datos y recuperación',
        icon: Database,
        module: 'DATA',
        matches: ['DATA', 'DATA_MAINTENANCE', 'PATIENT_MASTER_INDEX'],
      },
    ],
  },
];

export interface AdminWorkspaceLayoutProps {
  currentModule: ModuleType;
  visibleModules: readonly ModuleType[];
  onSelectModule: (module: ModuleType) => void;
  onPrefetchModule?: (module: ModuleType) => void;
  children: React.ReactNode;
}

const isSectionActive = (section: WorkspaceSection, currentModule: ModuleType): boolean =>
  section.matches.includes(currentModule);

/**
 * Unified workspace for Hospital Hanga Roa's administrative and management views.
 * Keeps every deep-link URL intact while presenting a calm two-pane layout with a sticky left rail.
 */
export const AdminWorkspaceLayout: React.FC<AdminWorkspaceLayoutProps> = ({
  currentModule,
  visibleModules,
  onSelectModule,
  onPrefetchModule,
  children,
}) => {
  const allowedSet = React.useMemo(() => new Set(visibleModules), [visibleModules]);
  const groups = React.useMemo(
    () =>
      WORKSPACE_GROUPS.map(group => ({
        ...group,
        sections: group.sections.filter(section => allowedSet.has(section.module)),
      })).filter(group => group.sections.length > 0),
    [allowedSet]
  );

  const activeSection = React.useMemo(
    () =>
      groups
        .flatMap(group => group.sections)
        .find(section => isSectionActive(section, currentModule)),
    [currentModule, groups]
  );

  const selectModule = (module: ModuleType) => {
    React.startTransition(() => {
      onSelectModule(module);
    });
  };

  return (
    <div
      data-testid="admin-workspace"
      className="mx-auto w-full max-w-[1440px] pt-1 pb-12 font-sans"
    >
      {/* Mobile / tablet compact section selector */}
      <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2 lg:hidden">
        <span className="shrink-0 text-xs font-semibold text-slate-700">Administración</span>
        <select
          aria-label="Sección de administración"
          value={activeSection?.module ?? currentModule}
          onChange={event => selectModule(event.target.value as ModuleType)}
          className="min-h-8 min-w-0 flex-1 max-w-[260px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs font-medium text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
        >
          {groups.map(group => (
            <optgroup key={group.id} label={group.label}>
              {group.sections.map(section => (
                <option key={section.id} value={section.module}>
                  {section.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside
          aria-label="Navegación de Gestión y Administración"
          className="sticky top-[calc(var(--hhr-navbar-height)+0.75rem)] hidden rounded-xl border border-slate-200/80 bg-white p-2.5 lg:block"
        >
          <div className="mb-2.5 border-b border-slate-100 px-2 pb-2">
            <p className="text-xs font-semibold text-slate-900">Gestión y Administración</p>
            <p className="text-[11px] text-slate-400">Hospital Hanga Roa</p>
          </div>
          <nav className="space-y-3" aria-label="Secciones administrativas">
            {groups.map(group => (
              <div key={group.id}>
                <p className="mb-1 px-2 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  {group.label}
                </p>
                <ul className="space-y-0.5">
                  {group.sections.map(section => {
                    const Icon = section.icon;
                    const active = isSectionActive(section, currentModule);
                    return (
                      <li key={section.id}>
                        <button
                          type="button"
                          aria-current={active ? 'page' : undefined}
                          onClick={() => selectModule(section.module)}
                          onPointerEnter={() => onPrefetchModule?.(section.module)}
                          onFocus={() => onPrefetchModule?.(section.module)}
                          className={clsx(
                            'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
                            active
                              ? 'bg-teal-50 font-semibold text-teal-800'
                              : 'font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                          )}
                        >
                          <Icon
                            size={14}
                            aria-hidden="true"
                            className={clsx(
                              'shrink-0',
                              active ? 'text-teal-700' : 'text-slate-400'
                            )}
                          />
                          <span className="truncate">{section.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </nav>
        </aside>

        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
};
