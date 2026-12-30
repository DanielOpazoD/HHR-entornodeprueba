import React from 'react';
import { Activity } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useFunctionsTelemetryData } from '@/features/admin/hooks/useFunctionsTelemetryData';
import { AccessRestricted } from './internal/AccessRestricted';
import { DailyRecordAuthorityRolloutCard } from './internal/functionsTelemetry/DailyRecordAuthorityRolloutCard';
import { FunctionsTelemetrySummaryCards } from './internal/functionsTelemetry/FunctionsTelemetrySummaryCards';
import { FunctionsTelemetryFilters } from './internal/functionsTelemetry/FunctionsTelemetryFilters';
import { FunctionsTelemetryTable } from './internal/functionsTelemetry/FunctionsTelemetryTable';
import { RayenClinicalEnrichmentRolloutCard } from './internal/functionsTelemetry/RayenClinicalEnrichmentRolloutCard';
import { canAccessFunctionsTelemetryView } from '@/shared/access/operationalAccessPolicy';

export const FunctionsTelemetryView: React.FC = () => {
  const { role } = useAuth();
  const {
    filteredEntries,
    summaries,
    authorityRolloutSummary,
    clinicalEnrichmentRolloutSummary,
    availableServices,
    loading,
    error,
    filters,
    setFilters,
    refresh,
  } = useFunctionsTelemetryData();

  if (!canAccessFunctionsTelemetryView(role)) {
    return <AccessRestricted />;
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Activity size={14} className="text-teal-700" aria-hidden="true" />
        <span>
          Telemetría de servicios del servidor (autoridad del censo y enriquecimiento clínico). Solo
          lectura.
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700"
        >
          {error}
        </div>
      )}

      <DailyRecordAuthorityRolloutCard summary={authorityRolloutSummary} />

      <RayenClinicalEnrichmentRolloutCard summary={clinicalEnrichmentRolloutSummary} />

      <FunctionsTelemetrySummaryCards summaries={summaries} />

      <FunctionsTelemetryFilters
        filters={filters}
        availableServices={availableServices}
        onChange={setFilters}
        onRefresh={refresh}
        loading={loading}
      />

      {summaries.length > 0 && <FunctionsTelemetryTable entries={filteredEntries} />}
    </div>
  );
};
