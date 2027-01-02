/**
 * @module LabViewerComparisonTable
 * @description Comparison table with dates as columns and lab variables as rows.
 * Adds clinical grouping, lightweight local pinning and quieter visual emphasis.
 */

import React from 'react';
import clsx from 'clsx';
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Clock,
  FileText,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type { LabPatient } from '@/types/domain/labExamTypes';
import type { LabAnalysisData } from '@/types/domain/labAnalyticsTypes';
import type { ExportConfig } from '../types/labViewerTypes';
import type { ComparisonGroupLabel } from '../constants/labComparisonGroupingConstants';
import {
  buildComparisonGroups,
  filterComparisonVariableNames,
  resolveInitialPinnedVariables,
  type ComparisonGroup,
} from '../controllers/labComparisonTableController';
import { formatLabExamColumnLabel } from '../controllers/labFormattingController';
import { LabExportConfigDialog } from './LabExportConfigDialog';
import { LabViewerComparisonRow } from './LabViewerComparisonRow';

interface LabViewerComparisonTableBodyProps {
  comparisonGroups: ComparisonGroup[];
  examDates: string[];
  data: LabAnalysisData;
  collapsedGroups: Set<ComparisonGroupLabel>;
  pinnedVariables: Set<string>;
  onToggleGroup: (label: ComparisonGroupLabel) => void;
  onTogglePin: (name: string) => void;
}

const LabViewerComparisonTableBody: React.FC<LabViewerComparisonTableBodyProps> = ({
  comparisonGroups,
  examDates,
  data,
  collapsedGroups,
  pinnedVariables,
  onToggleGroup,
  onTogglePin,
}) => (
  <tbody>
    {comparisonGroups.map(group => {
      const isCollapsed = collapsedGroups.has(group.label);

      return (
        <React.Fragment key={group.label}>
          <tr className="border-t border-slate-200 bg-slate-50/80">
            <td colSpan={examDates.length + 1} className="px-2 py-1">
              <button
                type="button"
                onClick={() => onToggleGroup(group.label)}
                className="flex w-full items-center justify-between gap-3 text-left"
              >
                <span className="inline-flex items-center gap-2">
                  {isCollapsed ? (
                    <ChevronRight size={13} className="text-slate-400" />
                  ) : (
                    <ChevronDown size={13} className="text-slate-400" />
                  )}
                  <span className="text-[9px] font-semibold uppercase tracking-[0.12em] text-slate-700">
                    {group.label}
                  </span>
                </span>
                <span className="text-[9px] text-slate-400">
                  {group.rows.length} variable{group.rows.length === 1 ? '' : 's'}
                </span>
              </button>
            </td>
          </tr>
          {!isCollapsed
            ? group.rows.map((name, index) => (
                <LabViewerComparisonRow
                  key={`${group.label}-${name}`}
                  name={name}
                  examDates={examDates}
                  data={data}
                  index={index}
                  isPinned={pinnedVariables.has(name)}
                  onTogglePin={onTogglePin}
                />
              ))
            : null}
        </React.Fragment>
      );
    })}
  </tbody>
);

interface LabViewerComparisonToolbarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  includeTimeInColumns: boolean;
  onIncludeTimeInColumnsChange: (value: boolean) => void;
  hiddenColumnCount: number;
  onRestoreColumns: () => void;
  onToggleExportConfig: () => void;
}

const LabViewerComparisonToolbar: React.FC<LabViewerComparisonToolbarProps> = ({
  searchQuery,
  onSearchChange,
  includeTimeInColumns,
  onIncludeTimeInColumnsChange,
  hiddenColumnCount,
  onRestoreColumns,
  onToggleExportConfig,
}) => (
  <div className="flex flex-wrap items-center justify-between gap-1.5">
    <div className="relative min-w-[220px] max-w-sm flex-1">
      <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
      <input
        type="text"
        value={searchQuery}
        onChange={event => onSearchChange(event.target.value)}
        placeholder="Buscar variable…"
        className="w-full rounded-lg border border-slate-200 bg-white py-1 pl-7 pr-2 text-[10px] text-slate-700 placeholder:text-slate-300 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/10"
      />
    </div>
    <div className="flex flex-wrap items-center gap-1.5">
      {hiddenColumnCount > 0 ? (
        <button
          type="button"
          onClick={onRestoreColumns}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-medium text-slate-600 transition-colors hover:bg-slate-50"
        >
          <RotateCcw size={11} />
          Mostrar columnas ({hiddenColumnCount})
        </button>
      ) : null}
      <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-white">
        <button
          type="button"
          aria-pressed={!includeTimeInColumns}
          onClick={() => onIncludeTimeInColumnsChange(false)}
          className={clsx(
            'inline-flex items-center gap-1 px-2 py-1 text-[10px] font-medium transition-colors',
            !includeTimeInColumns
              ? 'hhr-selected'
              : 'text-slate-500 hover:bg-slate-50 hover:text-slate-700'
          )}
        >
          <CalendarDays size={11} />
          Solo fecha
        </button>
        <button
          type="button"
          aria-pressed={includeTimeInColumns}
          onClick={() => onIncludeTimeInColumnsChange(true)}
          className={clsx(
            'inline-flex items-center gap-1 border-l border-slate-200 px-2 py-1 text-[10px] font-medium transition-colors',
            includeTimeInColumns
              ? 'hhr-selected'
              : 'text-slate-500 hover:bg-slate-50 hover:text-slate-700'
          )}
        >
          <Clock size={11} />
          Fecha + hora
        </button>
      </div>
      <button
        type="button"
        onClick={onToggleExportConfig}
        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-2.5 py-1 text-[10px] font-medium text-emerald-700 transition-colors hover:bg-emerald-50"
      >
        <FileText size={11} />
        Exportar Excel
      </button>
    </div>
  </div>
);

const loadLabExcelExporter = async () =>
  import('../services/labExcelService').then(module => module.exportComparisonToExcel);

export const LabViewerComparisonTable: React.FC<{
  data: LabAnalysisData;
  patient: LabPatient | null;
}> = ({ data, patient }) => {
  const allVariableNames = Object.keys(data.comparison);
  const { examDates } = data;
  const [showExportConfig, setShowExportConfig] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState('');
  const [includeTimeInColumns, setIncludeTimeInColumns] = React.useState(true);
  const [hiddenExamDates, setHiddenExamDates] = React.useState<Set<string>>(new Set());
  const [collapsedGroups, setCollapsedGroups] = React.useState<Set<ComparisonGroupLabel>>(
    new Set()
  );
  const [pinnedVariables, setPinnedVariables] = React.useState<Set<string>>(() =>
    resolveInitialPinnedVariables(allVariableNames)
  );

  const variableNames = React.useMemo(
    () => filterComparisonVariableNames(allVariableNames, searchQuery),
    [allVariableNames, searchQuery]
  );

  const comparisonGroups = React.useMemo(
    () => buildComparisonGroups(variableNames, allVariableNames, pinnedVariables),
    [variableNames, allVariableNames, pinnedVariables]
  );

  const visibleExamDates = React.useMemo(
    () => examDates.filter(date => !hiddenExamDates.has(date)),
    [examDates, hiddenExamDates]
  );

  const toggleGroup = (label: ComparisonGroupLabel) => {
    setCollapsedGroups(current => {
      const next = new Set(current);
      if (next.has(label)) {
        next.delete(label);
      } else {
        next.add(label);
      }
      return next;
    });
  };

  const togglePin = (name: string) => {
    setPinnedVariables(current => {
      const next = new Set(current);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  };

  const hideColumn = (date: string) => {
    setHiddenExamDates(current => new Set(current).add(date));
  };

  if (allVariableNames.length === 0) {
    return (
      <p className="py-8 text-center text-[12px] text-slate-400">No hay datos para comparar.</p>
    );
  }

  return (
    <div className="space-y-1.5">
      <LabViewerComparisonToolbar
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        includeTimeInColumns={includeTimeInColumns}
        onIncludeTimeInColumnsChange={setIncludeTimeInColumns}
        hiddenColumnCount={hiddenExamDates.size}
        onRestoreColumns={() => setHiddenExamDates(new Set())}
        onToggleExportConfig={() => setShowExportConfig(previous => !previous)}
      />

      {showExportConfig ? (
        <LabExportConfigDialog
          dates={visibleExamDates}
          variables={variableNames}
          includeTimeInColumns={includeTimeInColumns}
          onExport={async (config: ExportConfig) => {
            const exportComparisonToExcel = await loadLabExcelExporter();
            await exportComparisonToExcel(data, config, patient);
            setShowExportConfig(false);
          }}
          onCancel={() => setShowExportConfig(false)}
        />
      ) : null}

      <div className="rounded-xl border border-slate-200/80 bg-white shadow-sm">
        <table className="w-full border-collapse table-fixed">
          <colgroup>
            <col style={{ width: '156px', minWidth: '156px' }} />
            {visibleExamDates.map(date => (
              <col key={date} style={{ minWidth: includeTimeInColumns ? '88px' : '70px' }} />
            ))}
          </colgroup>
          <thead className="sticky top-0 z-20">
            <tr className="bg-slate-50">
              <th className="sticky left-0 z-30 border-r border-slate-200 bg-slate-50 px-2 py-1 text-left text-[8px] font-bold uppercase text-slate-500 whitespace-nowrap">
                Variable
              </th>
              {visibleExamDates.map(date => (
                <th
                  key={date}
                  className="px-1 py-1 text-center text-[8px] font-bold text-slate-500 whitespace-nowrap"
                  title={date}
                >
                  <span className="inline-flex items-center justify-center gap-1">
                    {formatLabExamColumnLabel(date, includeTimeInColumns)}
                    <button
                      type="button"
                      onClick={() => hideColumn(date)}
                      title={`Ocultar columna ${date}`}
                      className="inline-flex h-4 w-4 items-center justify-center rounded text-slate-300 transition-colors hover:bg-slate-200 hover:text-slate-600"
                    >
                      <X size={10} />
                    </button>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <LabViewerComparisonTableBody
            comparisonGroups={comparisonGroups}
            examDates={visibleExamDates}
            data={data}
            collapsedGroups={collapsedGroups}
            pinnedVariables={pinnedVariables}
            onToggleGroup={toggleGroup}
            onTogglePin={togglePin}
          />
        </table>
      </div>
    </div>
  );
};
