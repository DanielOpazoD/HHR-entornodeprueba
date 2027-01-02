/**
 * @module LabViewerTrendCharts
 * @description Trend line charts grouped by clinical category with scale-aware sub-charts.
 */

import React from 'react';
import { SearchX, TrendingUp } from 'lucide-react';
import type { LabAnalysisData, LabTrendGroup } from '@/types/domain/labAnalyticsTypes';
import { groupVariablesByScale } from './LabTrendChartHelpers';
import { UnitSubChart } from './LabTrendChartRenderers';
import { LabTrendToolbar } from './LabTrendToolbar';
import {
  countLabTrendVariables,
  filterLabTrendGroups,
  type LabTrendTimeRange,
} from '../controllers/labTrendFilterController';

interface LabChartErrorBoundaryProps {
  children: React.ReactNode;
  chartLabel?: string;
}

interface LabChartErrorBoundaryState {
  hasError: boolean;
}

/** Error boundary that catches rendering errors in Recharts components. */
export class LabChartErrorBoundary extends React.Component<
  LabChartErrorBoundaryProps,
  LabChartErrorBoundaryState
> {
  constructor(props: LabChartErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): LabChartErrorBoundaryState {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center rounded-xl border border-amber-200 bg-amber-50 px-4 py-8 text-center">
          <p className="text-[12px] text-amber-700">
            No se pudo renderizar el gráfico
            {this.props.chartLabel ? ` de ${this.props.chartLabel}` : ''}.
          </p>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Render a trend group card -- splits into sub-charts per unit AND scale for readability. */
const LabTrendGroupCard: React.FC<{ group: LabTrendGroup }> = ({ group }) => {
  const unitGroups = React.useMemo(() => groupVariablesByScale(group.variables), [group.variables]);

  return (
    <div
      data-lab-trend-card
      className="min-w-0 rounded-xl border border-slate-200/80 bg-white p-3 shadow-sm shadow-slate-200/30"
    >
      <h4 className="mb-2 text-[14px] font-bold tracking-tight text-slate-800">{group.label}</h4>
      <div className="space-y-3">
        {unitGroups.map((unitGroup, index) => {
          const prevCount = unitGroups
            .slice(0, index)
            .reduce((sum, candidate) => sum + Object.keys(candidate.vars).length, 0);

          return (
            <UnitSubChart
              key={`${unitGroup.unit}-${index}`}
              varEntries={unitGroup.vars}
              unit={unitGroup.unit}
              colorOffset={prevCount}
            />
          );
        })}
      </div>
    </div>
  );
};

// === MAIN COMPONENT ===

export const LabViewerTrendCharts: React.FC<{
  data: LabAnalysisData;
  chartsRef?: React.RefObject<HTMLDivElement | null>;
}> = ({ data, chartsRef }) => {
  const localChartsRef = React.useRef<HTMLDivElement>(null);
  const resolvedChartsRef = chartsRef || localChartsRef;
  const [timeRange, setTimeRange] = React.useState<LabTrendTimeRange>('all');
  const [searchTerm, setSearchTerm] = React.useState('');
  const [onlyAbnormal, setOnlyAbnormal] = React.useState(false);
  const filteredGroups = React.useMemo(
    () => filterLabTrendGroups(data.trendGroups, { timeRange, searchTerm, onlyAbnormal }),
    [data.trendGroups, onlyAbnormal, searchTerm, timeRange]
  );
  const totalVariables = React.useMemo(
    () => countLabTrendVariables(data.trendGroups),
    [data.trendGroups]
  );
  const visibleVariables = React.useMemo(
    () => countLabTrendVariables(filteredGroups),
    [filteredGroups]
  );
  if (data.trendGroups.length === 0) {
    return (
      <div className="py-8 text-center">
        <TrendingUp size={28} className="mx-auto mb-2 text-slate-200" />
        <p className="text-[12px] text-slate-400">
          Se necesitan al menos 2 exámenes con la misma variable para generar tendencias.
        </p>
      </div>
    );
  }

  return (
    <div>
      <LabTrendToolbar
        timeRange={timeRange}
        searchTerm={searchTerm}
        onlyAbnormal={onlyAbnormal}
        visibleVariables={visibleVariables}
        totalVariables={totalVariables}
        onTimeRangeChange={setTimeRange}
        onSearchTermChange={setSearchTerm}
        onOnlyAbnormalChange={setOnlyAbnormal}
      />
      {filteredGroups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 py-10 text-center">
          <SearchX size={26} className="mx-auto mb-2 text-slate-300" />
          <p className="text-[12px] font-semibold text-slate-600">
            No hay tendencias para estos filtros.
          </p>
          <button
            type="button"
            onClick={() => {
              setTimeRange('all');
              setSearchTerm('');
              setOnlyAbnormal(false);
            }}
            className="mt-2 text-[11px] font-semibold text-emerald-700 hover:text-emerald-800"
          >
            Mostrar todas
          </button>
        </div>
      ) : (
        <div ref={resolvedChartsRef} className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filteredGroups.map(group => (
            <LabChartErrorBoundary key={group.label} chartLabel={group.label}>
              <LabTrendGroupCard group={group} />
            </LabChartErrorBoundary>
          ))}
        </div>
      )}
    </div>
  );
};
