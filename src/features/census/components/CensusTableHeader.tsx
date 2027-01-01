import React from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Columns3, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import { useCensusToolbarMenuTarget } from '@/context/CensusToolbarMenuTargetContext';
import { DATE_STRIP_QUICK_ACTION_BASE_CLASS } from '@/shared/ui/dateStripQuickActionStyles';
import { ResizableHeader } from '@/features/census/components/ResizableHeader';
import { CensusActionHeaderCell } from '@/features/census/components/CensusActionHeaderCell';
import { resolveResetDayMenuEntryState } from '@/features/census/controllers/censusResetDayController';
import { getCensusHeaderColumns } from '@/features/census/controllers/censusTableColumnProfileController';
import type { CensusTableHeaderProps } from '@/features/census/types/censusTableComponentContracts';
import { useUpcClassificationWindowOpener } from './patient-row/UpcClassificationWindowContext';
import { useNursingScalesVisible } from '@/features/census/hooks/useCensusViewPreferences';
import {
  setCensusViewPreference,
  useCensusViewPreferences,
} from '@/features/census/hooks/useCensusViewPreferences';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';

const ALERTS_TOGGLE_CLASS =
  'inline-flex min-h-6 items-center gap-0.5 rounded border border-slate-200 bg-white px-1 py-0.5 text-[10px] font-semibold normal-case tracking-normal text-slate-600 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 print:hidden';

const AlertsViewToggle: React.FC<{ active: boolean }> = ({ active }) => (
  <button
    type="button"
    aria-pressed={active}
    title={
      active
        ? 'Volver a Signos, DMI, Scores y UPC'
        : 'Ver las alertas de la ficha en lugar de Signos, DMI, Scores y UPC'
    }
    onClick={() => setCensusViewPreference({ alertsView: !active })}
    className={clsx(
      ALERTS_TOGGLE_CLASS,
      !active && '@max-[145px]:min-h-7 @max-[145px]:min-w-6 @max-[145px]:justify-center'
    )}
    data-testid="census-alerts-view-toggle"
  >
    {active ? (
      <Columns3 size={10} aria-hidden="true" />
    ) : (
      <AlertTriangle size={10} aria-hidden="true" className="@max-[145px]:size-3" />
    )}
    {active ? 'Columnas' : <span className="@max-[145px]:sr-only">Alertas</span>}
  </button>
);

interface CensusResetDayMenuEntryProps {
  readOnly: boolean;
  canDeleteRecord: boolean;
  deniedMessage: string;
  onClearAll: () => Promise<void>;
}

/** «Limpiar datos del día» in the date-bar «⋯» menu, with the census confirmation and permissions. */
export const CensusResetDayMenuEntry: React.FC<CensusResetDayMenuEntryProps> = ({
  readOnly,
  canDeleteRecord,
  deniedMessage,
  onClearAll,
}) => {
  const target = useCensusToolbarMenuTarget();
  const state = resolveResetDayMenuEntryState({ readOnly, canDeleteRecord, deniedMessage });
  if (!target || !state.visible) return null;
  return createPortal(
    <button
      type="button"
      data-census-menu-action
      data-testid="census-reset-day-menu-entry"
      disabled={!state.enabled}
      onClick={() => void onClearAll()}
      title={state.title}
      className={`${DATE_STRIP_QUICK_ACTION_BASE_CLASS} border-slate-200 bg-slate-50 text-rose-700 transition-colors hover:bg-rose-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:opacity-60`}
    >
      <Trash2 size={13} aria-hidden="true" />
      <span>Limpiar datos del día</span>
    </button>,
    target
  );
};

/** Columns the «Alertas» view replaces with one cell, as `ClinicalAlertsViewCell` spans them. */
const ALERTS_VIEW_COLUMNS = ['admission', 'dmi', 'scores', 'upc'] as const;

const CensusTableHeaderComponent: React.FC<CensusTableHeaderProps> = ({
  scoresAction,
  readOnly,
  columns,
  isEditMode,
  canDeleteRecord,
  resetDayDeniedMessage,
  onClearAll,
  accessProfile,
  onResizeColumn,
}) => {
  // Each cell sticks on its own, so each carries the shared head skin. Its layer is
  // CENSUS_HEADER_LAYER.cell and the head's is CENSUS_TABLE_LAYER.scrollingHeader (censusLayers.ts).
  const headerClassName =
    'hhr-table-head sticky top-0 z-[var(--census-header-cell-layer)] py-1 px-1.5 border-r border-slate-200/80 text-center text-[11px] xl:text-xs leading-none font-semibold';
  const headerCells = getCensusHeaderColumns(accessProfile);
  const visibleWidth =
    columns.actions + headerCells.reduce((sum, cell) => sum + columns[cell.key], 0);
  const responsiveShare = (width: number): string => `${(width / visibleWidth) * 100}%`;
  const view = useCensusViewPreferences();
  const { openUpcWindow } = useUpcClassificationWindowOpener();
  const nursingScalesVisible = useNursingScalesVisible();
  const canSwitchView = !isSpecialistCensusAccessProfile(accessProfile ?? 'default');
  const alertsView = view.alertsView && canSwitchView;
  const alertsWidth = ALERTS_VIEW_COLUMNS.reduce((sum, key) => sum + columns[key], 0);

  return (
    <thead className="sticky top-0 z-[var(--census-scrolling-header-layer)]">
      <CensusResetDayMenuEntry
        readOnly={readOnly}
        canDeleteRecord={accessProfile === 'specialist' ? false : canDeleteRecord}
        deniedMessage={resetDayDeniedMessage}
        onClearAll={onClearAll}
      />
      <tr className="border-b border-slate-200 print:static">
        <CensusActionHeaderCell
          specialist={!canSwitchView}
          width={columns.actions}
          responsiveShare={responsiveShare(columns.actions)}
          isEditMode={isEditMode}
          onResize={onResizeColumn('actions')}
          headerClassName={clsx(headerClassName, 'census-column-actions')}
        />

        {headerCells.map(cell =>
          alertsView && (ALERTS_VIEW_COLUMNS as readonly string[]).includes(cell.key) ? (
            cell.key === 'admission' && (
              <th
                key="alerts"
                colSpan={ALERTS_VIEW_COLUMNS.length}
                className={clsx(headerClassName, 'census-column-alerts border-r-0')}
                style={
                  {
                    width: `${alertsWidth}px`,
                    '--census-column-share': responsiveShare(alertsWidth),
                  } as React.CSSProperties
                }
              >
                <span className="inline-flex items-center justify-center gap-1.5">
                  <span>Alertas de la ficha</span>
                  <AlertsViewToggle active />
                </span>
              </th>
            )
          ) : (
            <ResizableHeader
              key={cell.key}
              width={columns[cell.key]}
              responsiveShare={responsiveShare(columns[cell.key])}
              isEditMode={isEditMode}
              onResize={onResizeColumn(cell.key)}
              className={clsx(headerClassName, cell.className, `census-column-${cell.key}`)}
              title={cell.title}
              ariaLabel={
                cell.key === 'status'
                  ? 'Estado clínico'
                  : cell.key === 'access'
                    ? 'Accesos'
                    : undefined
              }
              minWidth={cell.key === 'status' ? cell.minWidth : undefined}
            >
              {cell.key === 'scores' && canSwitchView ? (
                <span className="@container block">
                  <span className="flex flex-wrap items-center justify-center gap-1 @max-[105px]:gap-px">
                    <span
                      className={clsx(
                        nursingScalesVisible &&
                          scoresAction &&
                          '@max-[105px]:text-[10px] @max-[105px]:tracking-tight @max-[86px]:sr-only'
                      )}
                    >
                      {cell.label}
                    </span>
                    {/* The reapplication shortcut only counts Braden and Downton. */}
                    {nursingScalesVisible && scoresAction}
                    <AlertsViewToggle active={false} />
                  </span>
                </span>
              ) : cell.key === 'upc' ? (
                <button
                  type="button"
                  aria-label="Abrir ronda de clasificación UPC"
                  aria-haspopup="dialog"
                  title="Abrir ronda de clasificación UPC"
                  onClick={event => {
                    event.currentTarget.focus();
                    openUpcWindow();
                  }}
                  className="min-h-6 rounded px-1 font-semibold text-teal-800 hover:bg-teal-50 focus-visible:outline-teal-700"
                >
                  {cell.label}
                </button>
              ) : (
                cell.label
              )}
            </ResizableHeader>
          )
        )}
      </tr>
    </thead>
  );
};

export const CensusTableHeader = React.memo(CensusTableHeaderComponent);
