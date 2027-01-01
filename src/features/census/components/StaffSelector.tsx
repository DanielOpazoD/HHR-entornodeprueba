import React from 'react';
import {
  Users,
  Settings,
  Sun,
  Moon,
  ChevronDown,
  ChevronsDown,
  ChevronsUp,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react';
import { useStaffContext, type StaffContextType } from '@/context/StaffContext';
import type { ShiftRoleStaffingMeta } from '@/services/staff/dailyRecordDetailedStaffing';
import { listedStaffPerson, type NursingRole } from '@/services/staff/eloisaStaffIdentity';
import {
  buildResolvedStaffSelectionOptions,
  exactStaffOption,
  isAmbiguousStaffName,
  isVacancySelection,
  resolveStaffSelectionValue,
} from '@/services/staff/staffSelectionPresentation';
import { formatStaffDisplayName } from '@/features/census/services/staffDisplayName';
import { partitionStaffOptions } from '@/services/staff/staffUsage';
import { StaffSelectionNameHint } from './StaffSelectionNameHint';
import {
  formatNurseCatalogNames,
  reconcileSelectedNurseName,
} from '@/services/staff/nurseIdentity';

type Shift = 'day' | 'night';

/** What differs between the nursing and TENS selectors, as data. */
interface StaffSelectorRoleConfig {
  label: string;
  /** Positions per shift. */
  slots: number[];
  selectWidthClass: string;
  /** Nurse names are re-capitalized against their catalog; TENS names are shown as saved. */
  reconcileCatalog: (catalog: string[]) => string[];
  reconcileSelected: (name: string, catalog: string[]) => string;
  /**
   * TENS shows a selection under the option spelled like it (#1506: «Ana Pena» shows «Ana Peña»);
   * nursing does not, as before the two selectors were joined.
   */
  matchesOptionSpelling: boolean;
  catalogControls: (staff: StaffContextType) => {
    unavailable?: boolean;
    retry?: () => void;
    openManager: () => void;
  };
}

const STAFF_SELECTOR_ROLES: Record<NursingRole, StaffSelectorRoleConfig> = {
  nurse: {
    label: 'Enfermería',
    slots: [0, 1],
    selectWidthClass: 'w-[75px]',
    reconcileCatalog: formatNurseCatalogNames,
    reconcileSelected: reconcileSelectedNurseName,
    matchesOptionSpelling: false,
    catalogControls: staff => ({
      unavailable: staff.nursesCatalogUnavailable,
      retry: staff.retryNursesCatalog,
      openManager: () => staff.setShowNurseManager(true),
    }),
  },
  tens: {
    label: 'TENS',
    slots: [0, 1, 2],
    selectWidthClass: 'w-[60px]',
    reconcileCatalog: catalog => catalog,
    reconcileSelected: name => name,
    matchesOptionSpelling: true,
    catalogControls: staff => ({
      unavailable: staff.tensCatalogUnavailable,
      retry: staff.retryTensCatalog,
      openManager: () => staff.setShowTensManager(true),
    }),
  },
};

const SHIFT_ROWS: Record<Shift, { title: string; icon: LucideIcon; iconClass: string }> = {
  day: {
    title: 'Turno largo',
    icon: Sun,
    iconClass: 'text-amber-600',
  },
  night: {
    title: 'Turno noche',
    icon: Moon,
    iconClass: 'text-slate-500',
  },
};

interface StaffSelectorProps {
  role: NursingRole;
  dayShift: string[];
  nightShift: string[];
  catalog: string[];
  onUpdate: (role: NursingRole, shift: Shift, index: number, name: string) => void;
  shiftIndicators?: Record<Shift, ShiftRoleStaffingMeta>;
  onOpenDetailedStaffing?: () => void;
  className?: string;
}

export const StaffSelector: React.FC<StaffSelectorProps> = ({
  role,
  dayShift,
  nightShift,
  catalog,
  onUpdate,
  shiftIndicators,
  onOpenDetailedStaffing,
  className,
}) => {
  const config = STAFF_SELECTOR_ROLES[role];
  const staff = useStaffContext();
  const { staffIdentities = [], staffUsage } = staff;
  const controls = config.catalogControls(staff);
  const [showAllNames, setShowAllNames] = React.useState<Record<string, boolean>>({});
  const reconciledCatalog = React.useMemo(
    () => config.reconcileCatalog(catalog),
    [config, catalog]
  );
  const reconciled = React.useMemo(() => {
    // A name two Eloísa people share is shown as written, never respelled as one of them.
    const reconcile = (name: string) =>
      isAmbiguousStaffName(name, staffIdentities, role)
        ? name
        : config.reconcileSelected(name, reconciledCatalog);
    return { day: dayShift.map(reconcile), night: nightShift.map(reconcile) };
  }, [config, dayShift, nightShift, reconciledCatalog, staffIdentities, role]);
  const options = React.useMemo(
    () =>
      buildResolvedStaffSelectionOptions(
        reconciledCatalog,
        [...reconciled.day, ...reconciled.night],
        staffIdentities,
        role
      ),
    [reconciledCatalog, reconciled, staffIdentities, role]
  );
  // Both roles show a saved name as the option written the same (case and spacing aside).
  const resolveSelected = (name: string | undefined) =>
    exactStaffOption(
      resolveStaffSelectionValue(
        name,
        staffIdentities,
        role,
        config.matchesOptionSpelling ? options : undefined
      ),
      options
    );
  const groups = partitionStaffOptions(
    options,
    [...reconciled.day, ...reconciled.night].map(resolveSelected),
    staffUsage?.[role],
    name => listedStaffPerson(name, staffIdentities, role)
  );
  const selectClassName = `block py-0 pl-0.5 xl:pl-1 max-xl:tracking-tight ${groups.hidden.length ? 'pr-6' : 'pr-2.5 xl:pr-4'} border border-slate-200 hover:border-slate-300 text-[10px] rounded-md h-6 pointer-fine:h-[21px] ${config.selectWidthClass} appearance-none transition-colors`;
  const raw: Record<Shift, string[]> = { day: dayShift, night: nightShift };

  const renderShiftRow = (shift: Shift) => {
    const row = SHIFT_ROWS[shift];
    const Icon = row.icon;
    const indicator = shiftIndicators?.[shift];
    const hasAdjustments = Boolean(
      indicator?.hasSpecialSchedule || (indicator?.extraCount ?? 0) > 0
    );
    return (
      <div className="flex items-center gap-0.5 xl:gap-1">
        <span
          className="relative inline-flex w-3 xl:w-4 shrink-0 justify-center"
          role="img"
          title={row.title}
          aria-label={row.title}
        >
          <Icon size={12} className={row.iconClass} aria-hidden="true" />
          {hasAdjustments && (
            <sup className="ml-0.5 text-[8px] font-semibold normal-case text-slate-400">*</sup>
          )}
        </span>
        {config.slots.map(idx => {
          const key = `${shift}-${idx}`;
          const label = `${config.label} · ${row.title.toLowerCase()} · puesto ${idx + 1}`;
          const hintId = `${role}-${shift}-${idx}-name`;
          const selected = resolveSelected(reconciled[shift][idx]);
          const vacant = isVacancySelection(raw[shift][idx]);
          const hasSelectionHint = !isVacancySelection(selected);
          return (
            <div
              key={key}
              data-staff-hint-anchor={hasSelectionHint ? '' : undefined}
              className="group relative min-w-0 hover:z-50 focus-within:z-50"
            >
              <select
                id={`staff-${role}-${shift}-${idx}`}
                name={`staff-${role}-${shift}-${idx}`}
                className={`${selectClassName} ${vacant ? 'bg-slate-100 text-slate-600' : 'bg-slate-50 text-slate-700'}`}
                value={selected}
                aria-describedby={vacant ? undefined : hintId}
                onChange={e => onUpdate(role, shift, idx, e.target.value)}
                aria-label={label}
              >
                {(showAllNames[key] ? options : groups.visible).map(n => (
                  <option key={n} value={n} title={n}>
                    {formatStaffDisplayName(n, staffIdentities, role)}
                  </option>
                ))}
              </select>
              <StaffSelectionNameHint id={hintId} name={selected} />
              {groups.hidden.length === 0 && (
                <ChevronDown
                  size={9}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="pointer-events-none absolute right-px xl:right-1 top-1/2 -translate-y-1/2 text-slate-500/80"
                />
              )}
              {groups.hidden.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAllNames(value => ({ ...value, [key]: !value[key] }))}
                  aria-expanded={Boolean(showAllNames[key])}
                  aria-label={`${showAllNames[key] ? 'Ocultar' : 'Mostrar'} nombres menos usados de ${label}`}
                  title={`${showAllNames[key] ? 'Ocultar' : 'Mostrar'} ${groups.hidden.length} nombres menos usados · últimos 90 censos locales`}
                  className="absolute top-1/2 -translate-y-1/2 right-0 inline-flex size-6 items-center justify-center rounded-r-md text-slate-500/80 hover:bg-slate-100 hover:text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                >
                  {showAllNames[key] ? (
                    <ChevronsUp size={10} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <ChevronsDown size={10} strokeWidth={1.75} aria-hidden="true" />
                  )}
                </button>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div
      className={`census-toolbar-card relative rounded-lg border border-slate-200 bg-white min-h-[76px] px-2 census-toolbar-rows hover:z-20 focus-within:z-20 hover:border-slate-300 transition-colors w-fit overflow-visible ${className || ''}`}
    >
      <div className="@container flex h-5 justify-between items-center">
        <button
          type="button"
          onClick={controls.openManager}
          className="min-h-6 census-toolbar-title text-slate-700 flex items-center gap-1 transition-colors hover:text-slate-900"
          aria-label={`Abrir catálogo de ${config.label}`}
        >
          <Users size={13} className="text-teal-700" /> {config.label}
        </button>
        {controls.unavailable && (
          <button
            type="button"
            onClick={controls.retry}
            className="inline-flex size-6 items-center justify-center text-[10px] text-slate-600 hover:text-teal-700 @min-[154px]:w-auto"
            title="No se pudo leer la lista. Reintentar"
            aria-label="No se pudo leer la lista. Reintentar"
          >
            <RefreshCw size={12} aria-hidden="true" className="@min-[154px]:hidden" />
            <span className="@max-[154px]:hidden">Reintentar</span>
          </button>
        )}
        <button
          type="button"
          onClick={onOpenDetailedStaffing}
          className="-mx-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          aria-label={`Abrir configuración detallada de ${config.label}`}
          title={`Abrir configuración detallada de ${config.label}`}
        >
          <Settings size={12} aria-hidden="true" />
        </button>
      </div>
      {renderShiftRow('day')}
      {renderShiftRow('night')}
    </div>
  );
};
