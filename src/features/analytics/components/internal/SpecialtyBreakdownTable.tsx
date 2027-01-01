import React from 'react';
import { specialtyPatients } from '../../services/minsal/traceability';
import type {
  MinsalCalculationOptions,
  MinsalStatistics,
  PatientTraceability,
  SpecialtyStats,
} from '@/types/domain/minsal';
import { DailyRecordMovementState as DailyRecord } from '@/types/domain/dailyRecordSlices';
import {
  buildSpecialtyTraceability,
  SpecialtyTraceabilityType,
} from '@/features/analytics/services/minsalStatsCalculator';
import { TraceabilityModal } from './TraceabilityModal';
import {
  calculateStayAverageFromTraceability,
  formatStayRange,
  getSpecialtyEventCount,
  getSpecialtySortValue,
  type SpecialtyBreakdownSortKey,
} from '@/features/analytics/controllers/specialtyBreakdownTableController';

interface SpecialtyBreakdownSortHeaderProps {
  label: string;
  column: SpecialtyBreakdownSortKey;
  sortKey: SpecialtyBreakdownSortKey;
  sortDirection: 'asc' | 'desc';
  onSort: (column: SpecialtyBreakdownSortKey) => void;
  className?: string;
  ariaLabel?: string;
}

const SpecialtyBreakdownSortHeader: React.FC<SpecialtyBreakdownSortHeaderProps> = ({
  label,
  column,
  sortKey,
  sortDirection,
  onSort,
  className = '',
  ariaLabel,
}) => (
  <button
    type="button"
    className={`inline-flex items-center justify-center gap-1 text-inherit font-semibold hover:text-sky-700 ${className}`}
    onClick={() => onSort(column)}
    aria-label={`Ordenar por ${(ariaLabel || label).toLowerCase()}`}
  >
    {label}
    <span className="text-[10px] text-slate-400">
      {sortKey === column ? (sortDirection === 'asc' ? '▲' : '▼') : ''}
    </span>
  </button>
);

interface SpecialtyBreakdownTotalRowProps {
  totalDiasOcupados: number;
  totalEgresos: number;
  totalFallecidos: number;
  totalTraslados: number;
  totalAerocardal: number;
  totalFach: number;
  totalMortalidad: number;
  totalPromedioDiasEstada: number;
  totalRange: string;
}

const SpecialtyBreakdownTotalRow: React.FC<SpecialtyBreakdownTotalRowProps> = ({
  totalDiasOcupados,
  totalEgresos,
  totalFallecidos,
  totalTraslados,
  totalAerocardal,
  totalFach,
  totalMortalidad,
  totalPromedioDiasEstada,
  totalRange,
}) => (
  <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
    <td className="sticky left-0 z-10 bg-slate-50 px-4 py-3 text-left text-slate-800">Total</td>
    <td className="px-4 py-3 text-center text-slate-800">{totalDiasOcupados}</td>
    <td className="px-4 py-3 text-center text-slate-800">{totalEgresos}</td>
    <td className="px-4 py-3 text-center text-slate-800">{totalFallecidos}</td>
    <td className="px-4 py-3 text-center text-slate-800">{totalTraslados}</td>
    <td className="px-4 py-3 text-center text-slate-800">{totalAerocardal}</td>
    <td className="px-4 py-3 text-center text-slate-800">{totalFach}</td>
    <td className="px-4 py-3 text-center text-slate-800">
      {totalDiasOcupados ? '100.0%' : '0.0%'}
    </td>
    <td className="px-4 py-3 text-center text-slate-800">{totalMortalidad.toFixed(1)}%</td>
    <td className="px-4 py-3 text-center text-slate-800">
      {totalPromedioDiasEstada.toFixed(2)} días
    </td>
    <td className="px-4 py-3 text-center text-slate-800">{totalRange}</td>
  </tr>
);

interface SpecialtyBreakdownToolbarProps {
  onlyRowsWithEvents: boolean;
  onToggleRowsWithEvents: () => void;
}

const SpecialtyBreakdownToolbar: React.FC<SpecialtyBreakdownToolbarProps> = ({
  onlyRowsWithEvents,
  onToggleRowsWithEvents,
}) => (
  <div className="flex flex-wrap items-center justify-between gap-3">
    <button
      type="button"
      className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition-colors ${
        onlyRowsWithEvents
          ? 'border-sky-200 bg-sky-50 text-sky-700'
          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
      }`}
      onClick={onToggleRowsWithEvents}
      aria-pressed={onlyRowsWithEvents}
    >
      Solo filas con eventos
    </button>
  </div>
);

interface SpecialtyBreakdownTableProps {
  data: SpecialtyStats[];
  records?: DailyRecord[];
  summary?: MinsalStatistics;
  calculationOptions?: MinsalCalculationOptions;
  onOpenCensusDate?: (date: string) => void;
}

const EVENT_COLORS = {
  egresos: 'text-slate-700',
  fallecidos: 'text-red-600',
  traslados: 'text-amber-600',
  aerocardal: 'text-cyan-700',
  fach: 'text-indigo-700',
};
const EVENT_KEYS = Object.keys(EVENT_COLORS) as (keyof typeof EVENT_COLORS)[];

const TRACEABILITY_TITLE_BY_TYPE: Record<Exclude<SpecialtyTraceabilityType, 'cma'>, string> = {
  'dias-cama': 'Días Cama',
  egresos: 'Egresos',
  fallecidos: 'Fallecidos',
  traslados: 'Traslados',
  aerocardal: 'Aerocardal',
  fach: 'FACH',
  estada: 'Estada de egresos',
};

export const SpecialtyBreakdownTable: React.FC<SpecialtyBreakdownTableProps> = ({
  data = [],
  records = [],
  summary,
  calculationOptions,
  onOpenCensusDate,
}) => {
  const [modalConfig, setModalConfig] = React.useState<{
    title: string;
    patients: PatientTraceability[];
    type: SpecialtyTraceabilityType;
  } | null>(null);
  const [sortKey, setSortKey] = React.useState<SpecialtyBreakdownSortKey>('diasOcupados');
  const [sortDirection, setSortDirection] = React.useState<'asc' | 'desc'>('desc');
  const [onlyRowsWithEvents, setOnlyRowsWithEvents] = React.useState(false);

  const handleOpenTraceability = (
    row: SpecialtyStats,
    type: Exclude<SpecialtyTraceabilityType, 'cma'>
  ) => {
    const specialty = String(row.specialty);
    setModalConfig({
      patients:
        specialtyPatients(row, type) ??
        buildSpecialtyTraceability(
          records,
          specialty,
          type,
          calculationOptions,
          summary ? { startDate: summary.periodStart, endDate: summary.periodEnd } : undefined
        ),
      title: `Detalle: ${TRACEABILITY_TITLE_BY_TYPE[type]} - ${specialty}`,
      type,
    });
  };

  const handleSort = (nextSortKey: SpecialtyBreakdownSortKey) => {
    if (sortKey === nextSortKey) {
      setSortDirection(current => (current === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setSortKey(nextSortKey);
    setSortDirection(nextSortKey === 'specialty' ? 'asc' : 'desc');
  };

  const visibleRows = React.useMemo(() => {
    const rows = onlyRowsWithEvents ? data.filter(row => getSpecialtyEventCount(row) > 0) : data;
    return [...rows].sort((a, b) => {
      const left = getSpecialtySortValue(a, sortKey);
      const right = getSpecialtySortValue(b, sortKey);
      const comparison =
        typeof left === 'string' || typeof right === 'string'
          ? String(left).localeCompare(String(right))
          : left - right;
      return sortDirection === 'asc' ? comparison : -comparison;
    });
  }, [data, onlyRowsWithEvents, sortDirection, sortKey]);

  const sortHeaderProps = { sortKey, sortDirection, onSort: handleSort };

  if (!data || data.length === 0) {
    return (
      <div className="text-center py-8 text-slate-400">
        No hay datos de especialidades para el período seleccionado.
      </div>
    );
  }

  const totalEgresos = data.reduce((sum, row) => sum + (row.egresos ?? 0), 0);
  const totalFallecidos = data.reduce((sum, row) => sum + (row.fallecidos ?? 0), 0);
  const totalTraslados = data.reduce((sum, row) => sum + (row.traslados ?? 0), 0);
  const totalAerocardal = data.reduce((sum, row) => sum + (row.aerocardal ?? 0), 0);
  const totalFach = data.reduce((sum, row) => sum + (row.fach ?? 0), 0);
  const totalDiasOcupados =
    summary?.diasCamaOcupados ?? data.reduce((sum, row) => sum + (row.diasOcupados ?? 0), 0);
  const totalEgresosConTraslados = totalEgresos + totalTraslados;
  const totalPromedioDiasEstada =
    summary?.promedioDiasEstada ?? calculateStayAverageFromTraceability(data);
  const totalMortalidad =
    summary?.mortalidadHospitalaria ??
    (totalEgresosConTraslados > 0 ? (totalFallecidos / totalEgresosConTraslados) * 100 : 0);
  const totalRange = formatStayRange(
    summary?.promedioDiasEstadaMinima,
    summary?.promedioDiasEstadaMaxima
  );

  return (
    <div className="space-y-3">
      <SpecialtyBreakdownToolbar
        onlyRowsWithEvents={onlyRowsWithEvents}
        onToggleRowsWithEvents={() => setOnlyRowsWithEvents(current => !current)}
      />
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full text-sm">
          <thead>
            <tr className="bg-slate-100">
              <th className="sticky left-0 z-20 bg-slate-100 text-left px-4 py-3 font-semibold text-slate-700 rounded-tl-lg">
                <SpecialtyBreakdownSortHeader
                  label="Especialidad"
                  column="specialty"
                  className="justify-start"
                  {...sortHeaderProps}
                />
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                <SpecialtyBreakdownSortHeader
                  label="Días-cama del período"
                  column="diasOcupados"
                  ariaLabel="días-cama"
                  {...sortHeaderProps}
                />
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                <SpecialtyBreakdownSortHeader
                  label="Egresos sin traslados"
                  column="egresos"
                  ariaLabel="egresos"
                  {...sortHeaderProps}
                />
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                <SpecialtyBreakdownSortHeader
                  label="Fallecidos incluidos"
                  column="fallecidos"
                  ariaLabel="fallecidos"
                  {...sortHeaderProps}
                />
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                <SpecialtyBreakdownSortHeader
                  label="Traslados del período"
                  column="traslados"
                  ariaLabel="traslados"
                  {...sortHeaderProps}
                />
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                Aerocardal del período
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                FACH del período
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                Contribución del período
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                <SpecialtyBreakdownSortHeader
                  label="Mortalidad del período"
                  column="tasaMortalidad"
                  ariaLabel="mortalidad"
                  {...sortHeaderProps}
                />
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700">
                <SpecialtyBreakdownSortHeader
                  label="Estada media de egresos"
                  column="promedioDiasEstada"
                  ariaLabel="estada"
                  {...sortHeaderProps}
                />
              </th>
              <th className="text-center px-4 py-3 font-semibold text-slate-700 rounded-tr-lg">
                Rango estada egresos
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.map((row, index) => {
              return (
                <tr
                  key={row.specialty}
                  className={`border-b border-slate-100 ${
                    index % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'
                  } hover:bg-sky-50 transition-colors`}
                >
                  <td className="sticky left-0 z-10 bg-inherit px-4 py-3 font-medium text-slate-800">
                    {row.specialty || 'Sin Especialidad'}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <button
                      onClick={() => handleOpenTraceability(row, 'dias-cama')}
                      className="inline-flex items-center justify-center min-w-[2rem] px-2 py-1 bg-sky-100 text-sky-700 rounded-full font-semibold hover:bg-sky-200 transition-colors cursor-pointer"
                      title="Ver detalle de pacientes"
                    >
                      {row.diasOcupados}
                    </button>
                  </td>
                  {EVENT_KEYS.map(type => {
                    const count = row[type] ?? 0;
                    return (
                      <td key={type} className="px-4 py-3 text-center">
                        <button
                          type="button"
                          onClick={() => handleOpenTraceability(row, type)}
                          className={`font-medium hover:underline cursor-pointer ${count > 0 ? EVENT_COLORS[type] : 'text-slate-400'}`}
                          disabled={count === 0}
                          title={`Ver detalle ${TRACEABILITY_TITLE_BY_TYPE[type]}`}
                        >
                          {count}
                        </button>
                      </td>
                    );
                  })}
                  <td className="px-4 py-3 text-center">
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-sky-500 rounded-full"
                          style={{ width: `${Math.min(row.contribucionRelativa, 100)}%` }}
                        />
                      </div>
                      <span className="text-xs font-medium text-slate-600 min-w-[3rem]">
                        {row.contribucionRelativa.toFixed(1)}%
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-center">
                    <span
                      className={`font-medium ${
                        row.tasaMortalidad > 5
                          ? 'text-red-600'
                          : row.tasaMortalidad > 0
                            ? 'text-orange-600'
                            : 'text-slate-400'
                      }`}
                    >
                      {row.tasaMortalidad.toFixed(1)}%
                    </span>
                  </td>
                  <td className="px-4 py-3 text-center text-slate-600">
                    {row.promedioDiasEstada.toFixed(2)} días
                  </td>
                  <td className="px-4 py-3 text-center text-slate-600">
                    <button
                      type="button"
                      onClick={() => handleOpenTraceability(row, 'estada')}
                      className="hover:underline cursor-pointer"
                      aria-label={`Ver casos de estada de ${row.specialty || 'Sin Especialidad'}`}
                      title="Ver casos que componen el rango de estada"
                    >
                      {formatStayRange(row.promedioDiasEstadaMinima, row.promedioDiasEstadaMaxima)}
                    </button>
                  </td>
                </tr>
              );
            })}
            <SpecialtyBreakdownTotalRow
              totalDiasOcupados={totalDiasOcupados}
              totalEgresos={totalEgresos}
              totalFallecidos={totalFallecidos}
              totalTraslados={totalTraslados}
              totalAerocardal={totalAerocardal}
              totalFach={totalFach}
              totalMortalidad={totalMortalidad}
              totalPromedioDiasEstada={totalPromedioDiasEstada}
              totalRange={totalRange}
            />
          </tbody>
        </table>
      </div>

      {modalConfig && (
        <TraceabilityModal
          isOpen
          onClose={() => setModalConfig(null)}
          title={modalConfig.title}
          patients={modalConfig.patients}
          type={modalConfig.type}
          onOpenCensusDate={onOpenCensusDate}
        />
      )}
    </div>
  );
};

export default SpecialtyBreakdownTable;
