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

type AnalyticsTab =
  | 'summary'
  | 'hospitalization'
  | 'cudyr-upc'
  | 'upc-clinical'
  | 'transfers'
  | 'cma'
  | 'specialties'
  | 'traceability';

const ANALYTICS_TABS: Array<{ id: AnalyticsTab; label: string }> = [
  { id: 'summary', label: 'Resumen' },
  { id: 'hospitalization', label: 'Hospitalización' },
  { id: 'cudyr-upc', label: 'CUDYR / UPC' },
  { id: 'upc-clinical', label: 'UPC clínico' },
  { id: 'transfers', label: 'Traslados' },
  { id: 'cma', label: 'CMA' },
  { id: 'specialties', label: 'Especialidades' },
  { id: 'traceability', label: 'Trazabilidad' },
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
      activeTab === 'hospitalization'
        ? generateDailyTrend(effectiveRangeRecords, activePeriod)
        : undefined,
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
      activeTab === 'traceability'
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
      <div className="flex flex-col items-center justify-center h-64 text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin mb-2" />
        <p>Cargando estadísticas MINSAL...</p>
      </div>
    );
  }

  // Error state
  if (error && !stats) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-4 px-4 text-center">
        <div
          role="alert"
          className="flex items-start gap-2.5 max-w-xl rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-left text-sm text-amber-950"
        >
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold">No se pudieron cargar las estadísticas MINSAL.</p>
            <p className="text-amber-800 mt-0.5">{error}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={refresh}
          className="px-4 py-2 bg-sky-600 text-white rounded-lg hover:bg-sky-700"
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
        <div className="flex flex-col items-center justify-center h-64 gap-4 px-4 text-center">
          <div
            role="alert"
            className="flex items-start gap-2.5 max-w-xl rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-left text-sm text-amber-950"
          >
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                No se pudieron verificar las reclasificaciones de especialidad.
              </p>
              <p className="text-amber-800 mt-0.5">{reclassificationsError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={refresh}
            className="px-4 py-2 bg-sky-600 text-white rounded-lg hover:bg-sky-700"
          >
            Reintentar
          </button>
        </div>
      );
    }

    return (
      <div className="flex flex-col items-center justify-center h-64 text-slate-400">
        <BarChart3 className="w-12 h-12 mb-4 text-slate-300" />
        <p>No hay datos suficientes para generar estadísticas.</p>
        <p className="text-sm mt-2">Comienza a registrar datos en el censo diario.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-800 flex items-center gap-2">
            <BarChart3 className="w-7 h-7 text-sky-600" />
            Estadísticas MINSAL/DEIS
          </h2>
          <p className="text-slate-500 mt-1">
            Indicadores hospitalarios según estándares del Ministerio de Salud
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={refresh}
            className="p-2 text-slate-500 hover:text-sky-600 hover:bg-sky-50 rounded-lg transition-colors"
            title="Actualizar datos"
            aria-label={
              activeTab === 'cudyr-upc'
                ? 'Actualizar datos de CUDYR / UPC desde HHR'
                : 'Actualizar datos'
            }
            disabled={isRefreshing}
            aria-busy={isRefreshing}
          >
            <RefreshCw className={`w-5 h-5 ${isRefreshing ? 'animate-spin' : ''}`} />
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
            className="flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-700 transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Download className="w-4 h-4" />
            Exportar Excel
          </button>
        </div>
      </header>

      {(error || reclassificationsError || remoteStatsWarning) && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                {error
                  ? 'No se pudieron actualizar los registros. Se muestran los últimos datos disponibles.'
                  : reclassificationsError
                    ? 'No se pudieron verificar las reclasificaciones de especialidad.'
                    : 'No se pudieron actualizar las estadísticas remotas del período.'}
              </p>
              <p className="text-amber-800 mt-0.5">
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
            className="shrink-0 self-start sm:self-center px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-amber-900 font-semibold hover:bg-amber-100 transition-colors"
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

      {/* Period Info */}
      <div className="text-sm text-slate-500 bg-slate-50 px-4 py-2 rounded-lg">
        Período:{' '}
        <span className="font-medium text-slate-700">{formatDateDDMMYYYY(stats.periodStart)}</span>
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
      </div>

      <nav
        role="tablist"
        aria-label="Secciones de estadísticas"
        className="flex gap-2 overflow-x-auto border-b border-slate-200"
      >
        {ANALYTICS_TABS.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={`shrink-0 border-b-2 px-3 py-2 text-sm font-semibold transition-colors ${
              activeTab === tab.id
                ? 'border-sky-600 text-sky-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {activeTab === 'summary' && (
        <section className="space-y-6">
          <MinsalKPICards stats={stats} />
          <AnalyticsComparisonPanel comparison={comparison} />
        </section>
      )}

      {activeTab === 'hospitalization' && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white p-6 rounded-lg shadow-sm border border-slate-200">
            <div className="mb-4">
              <h3 className="font-bold text-slate-700">{copy.trendTitle}</h3>
              <p className="text-xs text-slate-500 mt-1">{copy.trendSubtitle}</p>
            </div>
            <OccupancyTrendChart data={trendData ?? []} />
          </div>

          <div className="bg-white p-6 rounded-lg shadow-sm border border-slate-200">
            <div className="mb-4">
              <h3 className="font-bold text-slate-700">{copy.currentSnapshotTitle}</h3>
              <p className="text-xs text-slate-500 mt-1">{copy.currentSnapshotSubtitle}</p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="bg-sky-50 rounded-lg p-4 text-center">
                <div className="text-4xl font-bold text-sky-600">
                  {stats.pacientesActuales ?? 0}
                </div>
                <div className="text-sm text-sky-800 mt-1">Pacientes del último registro</div>
              </div>
              <div className="bg-emerald-50 rounded-lg p-4 text-center">
                <div className="text-4xl font-bold text-emerald-600">{stats.camasLibres ?? 0}</div>
                <div className="text-sm text-emerald-800 mt-1">
                  Camas libres del último registro
                </div>
              </div>
              <div className="bg-orange-50 rounded-lg p-4 text-center">
                <div className="text-4xl font-bold text-orange-600">
                  {stats.camasBloqueadas ?? 0}
                </div>
                <div className="text-sm text-orange-800 mt-1">
                  Camas bloqueadas del último registro
                </div>
              </div>
              <div className="bg-slate-50 rounded-lg p-4 text-center">
                <div className="text-4xl font-bold text-slate-700">
                  {stats.tasaOcupacionActual ?? 0}%
                </div>
                <div className="text-sm text-slate-700 mt-1">{copy.currentOccupancyLabel}</div>
              </div>
            </div>
          </div>
        </section>
      )}

      {activeTab === 'cudyr-upc' && <CudyrUpcAnalysisSection records={allRecords} />}

      {activeTab === 'upc-clinical' && <UpcClinicalAnalyticsSection records={allRecords} />}

      {activeTab === 'transfers' && (
        <TransferAnalyticsSection records={effectiveRangeRecords} period={activePeriod} />
      )}

      {activeTab === 'cma' && (
        <CmaStatsSection cma={stats.cma} onOpenCensusDate={onOpenCensusDate} />
      )}

      {activeTab === 'specialties' && (
        <section className="space-y-6">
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
          <div className="bg-white p-6 rounded-lg shadow-sm border border-slate-200">
            <h3 className="font-bold text-slate-700 mb-4">Desglose por especialidad del período</h3>
            {reclassificationsError ? (
              <div
                role="status"
                className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900"
              >
                Distribución preliminar sin reclasificaciones verificadas. Reintenta antes de usar o
                exportar estas cifras.
              </div>
            ) : !isReclassificationsVerified ? (
              <div
                role="status"
                className="mb-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-600"
              >
                Actualizando la distribución por especialidad con las reclasificaciones vigentes...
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
        </section>
      )}

      {activeTab === 'traceability' && (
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
      )}

      {/* Footer Info */}
      <div className="text-xs text-slate-400 text-center py-4">
        Indicadores calculados según normativa MINSAL/DEIS Chile
      </div>
    </div>
  );
};

export default AnalyticsView;
