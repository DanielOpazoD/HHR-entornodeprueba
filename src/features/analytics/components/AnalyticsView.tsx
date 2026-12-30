/**
 * AnalyticsView - MINSAL/DEIS Statistics Dashboard
 * Hospital statistics following Chilean Ministry of Health standards
 */

import React from 'react';
import { AlertTriangle, Loader2, Download, BarChart3, RefreshCw } from 'lucide-react';
import { useMinsalStats } from '@/features/analytics/hooks/useMinsalStats';
import { useAuth } from '@/context/AuthContext';
import { DateRangeSelector } from './internal/DateRangeSelector';
import { MinsalKPICards } from './internal/MinsalKPICards';
import { SpecialtyBreakdownTable } from './internal/SpecialtyBreakdownTable';
import { OccupancyTrendChart } from './internal/OccupancyTrendChart';
import { CmaStatsSection } from './internal/CmaStatsSection';
import { SpecialtyReportingControls } from './internal/SpecialtyReportingControls';
import { CudyrUpcAnalysisSection } from './internal/CudyrUpcAnalysisSection';
import { TransferAnalyticsSection } from './internal/TransferAnalyticsSection';
import { UpcClinicalAnalyticsSection } from './internal/UpcClinicalAnalyticsSection';
import {
  AnalyticsComparisonPanel,
  AnalyticsTraceabilityPanel,
} from './internal/AnalyticsSummaryPanels';
import {
  buildReclassificationRequest,
  type ReclassificationTarget,
  buildAnalyticsMovementReclassificationRows,
} from '@/features/analytics/controllers/analyticsSpecialtyReclassificationController';
import { generateDailyTrend } from '../services/minsalStatsCalculator';
import { buildAnalyticsDataQualityIssues } from '../services/minsal/minsalStatsInsights';
import { resolveAnalyticsPresentationCopy } from '@/features/analytics/controllers/minsalAnalyticsPresentationController';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { useNotification } from '@/context/UIContext';
import { createScopedLogger } from '@/services/utils/loggerScope';
import type { SpecialtyGroupingMode } from '@/types/domain/minsal';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';

interface AnalyticsViewProps {
  onOpenCensusDate?: (date: string) => void;
}

const analyticsViewLogger = createScopedLogger('AnalyticsView');

type AnalyticsTab = 'summary' | 'critical-care' | 'transfers' | 'cma' | 'specialties';

const ANALYTICS_TABS: Array<{ id: AnalyticsTab; label: string }> = [
  { id: 'summary', label: 'Resumen' },
  { id: 'critical-care', label: 'Cuidados críticos' },
  { id: 'transfers', label: 'Traslados' },
  { id: 'cma', label: 'CMA' },
  { id: 'specialties', label: 'Especialidades' },
];

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({ onOpenCensusDate }) => {
  const copy = resolveAnalyticsPresentationCopy();
  const { error: notifyError } = useNotification();
  const auth = useAuth();
  const isAdmin = isAdminAppRole(auth.role) || isAdminAppRole(auth.currentUser?.role);
  const [specialtyGroupingMode, setSpecialtyGroupingMode] =
    React.useState<SpecialtyGroupingMode>('detailed');
  const [activeTab, setActiveTab] = React.useState<AnalyticsTab>('summary');
  const calculationOptions = React.useMemo(
    () => ({
      specialtyGroupingMode,
    }),
    [specialtyGroupingMode]
  );
  const {
    stats,
    allRecords,
    rangeRecords,
    dateRange,
    setPreset,
    setCustomRange,
    setCurrentYearMonth,
    isLoading,
    isRefreshing,
    error,
    refresh,
    comparison,
    reclassifications,
    rangeReclassifications,
    reclassificationsError = null,
    remoteStatsWarning = null,
    isReclassificationsVerified = !reclassificationsError,
    canExportExcel = Boolean(stats) && isReclassificationsVerified,
    saveReclassification,
    isSavingReclassification,
  } = useMinsalStats('lastMonth', calculationOptions);

  const effectiveRangeRecords = rangeRecords ?? allRecords;
  const effectiveReclassifications = rangeReclassifications ?? reclassifications;
  const activePeriod = React.useMemo(
    () => (stats ? { startDate: stats.periodStart, endDate: stats.periodEnd } : undefined),
    [stats]
  );

  const trendData = React.useMemo(
    () =>
      activeTab === 'summary' ? generateDailyTrend(effectiveRangeRecords, activePeriod) : undefined,
    [activePeriod, activeTab, effectiveRangeRecords]
  );
  const reclassificationRows = React.useMemo(
    () =>
      activeTab === 'specialties'
        ? buildAnalyticsMovementReclassificationRows(
            effectiveRangeRecords,
            effectiveReclassifications,
            activePeriod
          )
        : [],
    [activePeriod, activeTab, effectiveRangeRecords, effectiveReclassifications]
  );
  const specialtyTraceabilityOptions = React.useMemo(
    () => ({
      specialtyGroupingMode,
      specialtyReclassifications: effectiveReclassifications,
    }),
    [effectiveReclassifications, specialtyGroupingMode]
  );

  const dataQualityIssues = React.useMemo(
    () =>
      activeTab === 'specialties'
        ? buildAnalyticsDataQualityIssues(allRecords, specialtyTraceabilityOptions)
        : [],
    [activeTab, allRecords, specialtyTraceabilityOptions]
  );
  const handleReclassificationChange = React.useCallback(
    async (row: ReclassificationTarget, specialty: string) => {
      if (!isAdmin || !isReclassificationsVerified || isSavingReclassification) return;
      try {
        await saveReclassification(buildReclassificationRequest(row, specialty));
      } catch (err) {
        analyticsViewLogger.error('Error saving specialty reclassification', err);
        notifyError(
          'No se pudo confirmar la reclasificación',
          'Revisa la especialidad guardada. Si falta el cambio, vuelve a seleccionarla.'
        );
      }
    },
    [
      isAdmin,
      isSavingReclassification,
      isReclassificationsVerified,
      notifyError,
      saveReclassification,
    ]
  );

  const handleExportExcel = async () => {
    if (!stats || !canExportExcel) return;
    try {
      const { exportMinsalToExcel } =
        await import('@/features/analytics/services/minsalExcelExporter');
      const result = await exportMinsalToExcel(
        stats,
        trendData ?? generateDailyTrend(effectiveRangeRecords, activePeriod)
      );
      if (result.outcome === 'failed') {
        analyticsViewLogger.error(`MINSAL Excel rejected by validation: ${result.reason}`);
        notifyError('No se pudo generar el Excel MINSAL', result.userSafeMessage);
      }
    } catch (err) {
      analyticsViewLogger.error('Error exporting analytics to Excel', err);
      notifyError(
        'Error al exportar Excel',
        'Comprueba la conexión y vuelve a exportar. Si falla de nuevo, selecciona un período más corto.'
      );
    }
  };

  // Loading state
  if (isLoading) {
    return (
      <div className="flex h-56 flex-col items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500">
        <Loader2 className="mb-2 h-6 w-6 animate-spin text-teal-700" />
        <p className="text-xs font-medium">Cargando estadísticas MINSAL…</p>
      </div>
    );
  }

  // Error state
  if (error && !stats) {
    return (
      <div className="flex h-56 flex-col items-center justify-center gap-3 px-4 text-center">
        <div
          role="alert"
          className="flex max-w-xl items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-left text-xs text-amber-950"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <p className="font-semibold">No se pudieron cargar las estadísticas MINSAL.</p>
            <p className="mt-0.5 text-amber-800">{error}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={refresh}
          className="rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800"
        >
          Reintentar
        </button>
      </div>
    );
  }

  // No data state
  if (!stats) {
    if (reclassificationsError) {
      return (
        <div className="flex h-56 flex-col items-center justify-center gap-3 px-4 text-center">
          <div
            role="alert"
            className="flex max-w-xl items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-left text-xs text-amber-950"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <p className="font-semibold">
                No se pudieron verificar las reclasificaciones de especialidad.
              </p>
              <p className="mt-0.5 text-amber-800">{reclassificationsError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={refresh}
            className="rounded-lg bg-teal-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-800"
          >
            Reintentar
          </button>
        </div>
      );
    }

    return (
      <div className="flex h-56 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 text-slate-500">
        <BarChart3 className="mb-3 h-8 w-8 text-slate-300" />
        <p className="text-sm font-medium text-slate-700">
          No hay datos suficientes para generar estadísticas.
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Comienza a registrar datos en el censo diario.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-8">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-teal-700">
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Estadísticas MINSAL/DEIS</h2>
            <p className="text-xs text-slate-500 tabular-nums">
              Período:{' '}
              <span className="font-medium text-slate-700">
                {formatDateDDMMYYYY(stats.periodStart)}
              </span>
              {' → '}
              <span className="font-medium text-slate-700">
                {formatDateDDMMYYYY(stats.periodEnd)}
              </span>{' '}
              <span className="text-slate-400">
                ({stats.totalDays} días con datos
                {stats.calendarDays &&
                  stats.calendarDays !== stats.totalDays &&
                  ` de ${stats.calendarDays} días calendario`}
                )
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={refresh}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:bg-slate-50 hover:text-teal-700 disabled:opacity-50"
            title="Actualizar datos"
            aria-label={
              activeTab === 'critical-care'
                ? 'Actualizar datos de cuidados críticos desde HHR'
                : 'Actualizar datos'
            }
            disabled={isRefreshing}
            aria-busy={isRefreshing}
          >
            <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={!canExportExcel}
            title={
              !canExportExcel
                ? reclassificationsError
                  ? 'Exportación bloqueada: no se pudieron verificar las reclasificaciones de especialidad'
                  : 'Exportación bloqueada mientras se verifican las estadísticas y reclasificaciones de especialidad'
                : undefined
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Exportar Excel
          </button>
        </div>
      </header>

      {(error || reclassificationsError || remoteStatsWarning) && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <p className="font-semibold">
                {error
                  ? 'No se pudieron actualizar los registros. Se muestran los últimos datos disponibles.'
                  : reclassificationsError
                    ? 'No se pudieron verificar las reclasificaciones de especialidad.'
                    : 'No se pudieron actualizar las estadísticas remotas del período.'}
              </p>
              <p className="mt-0.5 text-amber-800">
                {error
                  ? 'Revisa la conexión y vuelve a intentarlo antes de exportar.'
                  : reclassificationsError
                    ? 'La distribución por especialidad no está verificada y la exportación a Excel MINSAL permanece deshabilitada hasta recuperar la lectura.'
                    : `${remoteStatsWarning} La exportación a Excel MINSAL permanece deshabilitada hasta recuperar la lectura.`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={isRefreshing}
            className="shrink-0 self-start rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 transition-colors hover:bg-amber-100 sm:self-center"
          >
            Reintentar
          </button>
        </div>
      )}

      {/* Date Range Selector */}
      <DateRangeSelector
        currentPreset={dateRange.preset}
        customStartDate={dateRange.startDate}
        customEndDate={dateRange.endDate}
        currentYearMonth={dateRange.currentYearMonth}
        onPresetChange={setPreset}
        onCustomRangeChange={setCustomRange}
        onCurrentYearMonthChange={setCurrentYearMonth}
      />

      <nav
        role="tablist"
        aria-label="Secciones de estadísticas"
        className="flex gap-1 overflow-x-auto border-b border-slate-200"
      >
        {ANALYTICS_TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`shrink-0 border-b-2 px-3 py-2 text-xs font-semibold transition-colors ${
              activeTab === tab.id
                ? 'border-teal-700 text-teal-800'
                : 'border-transparent text-slate-500 hover:text-slate-900'
            }`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {activeTab === 'summary' && (
        <section className="space-y-4">
          <MinsalKPICards stats={stats} />
          <AnalyticsComparisonPanel comparison={comparison} />

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="mb-3">
                <h3 className="text-sm font-semibold text-slate-900">{copy.trendTitle}</h3>
                <p className="mt-0.5 text-xs text-slate-500">{copy.trendSubtitle}</p>
              </div>
              <OccupancyTrendChart data={trendData ?? []} />
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="mb-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  {copy.currentSnapshotTitle}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">{copy.currentSnapshotSubtitle}</p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3.5 text-center">
                  <div className="text-2xl font-semibold tabular-nums text-teal-700">
                    {stats.pacientesActuales ?? 0}
                  </div>
                  <div className="mt-1 text-xs font-medium text-slate-600">
                    Pacientes del último registro
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3.5 text-center">
                  <div className="text-2xl font-semibold tabular-nums text-emerald-700">
                    {stats.camasLibres ?? 0}
                  </div>
                  <div className="mt-1 text-xs font-medium text-slate-600">
                    Camas libres del último registro
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3.5 text-center">
                  <div className="text-2xl font-semibold tabular-nums text-amber-700">
                    {stats.camasBloqueadas ?? 0}
                  </div>
                  <div className="mt-1 text-xs font-medium text-slate-600">
                    Camas bloqueadas del último registro
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3.5 text-center">
                  <div className="text-2xl font-semibold tabular-nums text-slate-800">
                    {stats.tasaOcupacionActual ?? 0}%
                  </div>
                  <div className="mt-1 text-xs font-medium text-slate-600">
                    {copy.currentOccupancyLabel}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'critical-care' && (
        <section className="space-y-5">
          <CudyrUpcAnalysisSection records={allRecords} />
          <UpcClinicalAnalyticsSection records={allRecords} />
        </section>
      )}

      {activeTab === 'transfers' && (
        <TransferAnalyticsSection records={effectiveRangeRecords} period={activePeriod} />
      )}

      {activeTab === 'cma' && (
        <CmaStatsSection cma={stats.cma} onOpenCensusDate={onOpenCensusDate} />
      )}

      {activeTab === 'specialties' && (
        <section className="space-y-4">
          <SpecialtyReportingControls
            groupingMode={specialtyGroupingMode}
            rows={reclassificationRows}
            canEdit={isAdmin && isReclassificationsVerified}
            isSaving={isSavingReclassification}
            reclassificationsError={reclassificationsError}
            isReclassificationsVerified={isReclassificationsVerified}
            onGroupingModeChange={setSpecialtyGroupingMode}
            onReclassificationChange={handleReclassificationChange}
          />
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <h3 className="mb-3 text-sm font-semibold text-slate-900">
              Desglose por especialidad del período
            </h3>
            {reclassificationsError ? (
              <div
                role="status"
                className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900"
              >
                Distribución preliminar sin reclasificaciones verificadas. Reintenta antes de usar o
                exportar estas cifras.
              </div>
            ) : !isReclassificationsVerified ? (
              <div
                role="status"
                className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600"
              >
                Actualizando la distribución por especialidad con las reclasificaciones vigentes…
              </div>
            ) : null}
            <SpecialtyBreakdownTable
              data={stats.porEspecialidad || []}
              records={effectiveRangeRecords}
              summary={stats}
              calculationOptions={specialtyTraceabilityOptions}
              onOpenCensusDate={onOpenCensusDate}
            />
          </div>

          <AnalyticsTraceabilityPanel
            dataQualityIssues={dataQualityIssues}
            hasRecords={allRecords.length > 0}
            isSaving={isSavingReclassification}
            onReclassify={
              isAdmin && isReclassificationsVerified ? handleReclassificationChange : undefined
            }
            reclassifications={reclassifications}
            reclassificationsError={reclassificationsError}
            isReclassificationsVerified={isReclassificationsVerified}
            onOpenCensusDate={onOpenCensusDate}
          />
        </section>
      )}
    </div>
  );
};

export default AnalyticsView;
