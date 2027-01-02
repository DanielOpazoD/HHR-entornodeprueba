import React from 'react';
import { Activity, AlertTriangle, CheckCircle2, Gauge, ShieldCheck } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useFunctionsTelemetryData } from '@/features/admin/hooks/useFunctionsTelemetryData';
import type {
  DailyRecordAuthorityRolloutRecommendation,
  DailyRecordAuthorityRolloutSummary,
  RayenClinicalEnrichmentRolloutRecommendation,
  RayenClinicalEnrichmentRolloutSummary,
} from '@/features/admin/types/functionsTelemetry';
import { formatTimestamp } from '@/utils/dateDisplayUtils';
import { AccessRestricted } from './internal/AccessRestricted';
import { FunctionsTelemetrySummaryCards } from './internal/functionsTelemetry/FunctionsTelemetrySummaryCards';
import { FunctionsTelemetryFilters } from './internal/functionsTelemetry/FunctionsTelemetryFilters';
import { FunctionsTelemetryTable } from './internal/functionsTelemetry/FunctionsTelemetryTable';
import {
  TelemetryRolloutCard,
  type TelemetryRolloutBadge,
} from './internal/functionsTelemetry/TelemetryRolloutCard';
import { canAccessFunctionsTelemetryView } from '@/shared/access/operationalAccessPolicy';

const authorityRecommendationCopy: Record<
  DailyRecordAuthorityRolloutRecommendation,
  TelemetryRolloutBadge
> = {
  insufficient_data: {
    label: 'Sin evidencia suficiente',
    tone: 'bg-slate-50 border-slate-200 text-slate-700',
    icon: <ShieldCheck size={18} />,
  },
  ready_for_enforced: {
    label: 'Listo para enforced',
    tone: 'bg-emerald-50 border-emerald-200 text-emerald-700',
    icon: <CheckCircle2 size={18} />,
  },
  monitor_enforced: {
    label: 'Enforced en monitoreo',
    tone: 'bg-sky-50 border-sky-200 text-sky-700',
    icon: <ShieldCheck size={18} />,
  },
  investigate: {
    label: 'Investigar antes de activar',
    tone: 'bg-amber-50 border-amber-200 text-amber-700',
    icon: <AlertTriangle size={18} />,
  },
};

const formatRolloutDate = (iso?: string) =>
  iso
    ? (formatTimestamp(iso, {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }) ?? iso)
    : '-';

export const DailyRecordAuthorityRolloutCard: React.FC<{
  summary: DailyRecordAuthorityRolloutSummary;
}> = ({ summary }) => (
  <TelemetryRolloutCard
    title="Autoridad censo diario"
    titleIcon={<ShieldCheck size={18} />}
    description="Resumen operativo de validación y escritura autoritativa del censo diario."
    badge={authorityRecommendationCopy[summary.recommendation]}
    gridClassName="grid-cols-2 md:grid-cols-4 lg:grid-cols-8"
    metrics={[
      { label: 'Total', value: summary.total },
      { label: 'Shadow', value: summary.shadowRuns },
      { label: 'Enforced', value: summary.enforcedWrites },
      { label: 'Éxitos', value: summary.successCount },
      { label: 'Fallas', value: summary.failureCount },
      { label: 'Bloqueos', value: summary.blockedCount },
      { label: 'Permisos', value: summary.permissionDeniedCount },
      { label: 'Fallback degenerado', value: summary.degenerateFallbackEpisodeKeys },
    ]}
    footer={
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs opacity-80">
        <span>
          Fallback episodeKey:{' '}
          <strong className="font-semibold">{summary.fallbackEpisodeKeys}</strong>
        </span>
        <span>
          Última señal:{' '}
          <strong className="font-semibold">{formatRolloutDate(summary.lastEntryAt)}</strong>
        </span>
      </div>
    }
  />
);

const enrichmentRecommendationCopy: Record<
  RayenClinicalEnrichmentRolloutRecommendation,
  TelemetryRolloutBadge
> = {
  insufficient_data: {
    label: 'Sin evidencia del lote',
    tone: 'bg-slate-50 border-slate-200 text-slate-700',
    icon: <Gauge size={18} />,
  },
  monitor_enforced: {
    label: 'Lote activo en monitoreo',
    tone: 'bg-sky-50 border-sky-200 text-sky-700',
    icon: <ShieldCheck size={18} />,
  },
  investigate: {
    label: 'Revisar fallos del lote',
    tone: 'bg-amber-50 border-amber-200 text-amber-700',
    icon: <AlertTriangle size={18} />,
  },
};

export const RayenClinicalEnrichmentRolloutCard: React.FC<{
  summary: RayenClinicalEnrichmentRolloutSummary;
}> = ({ summary }) => (
  <TelemetryRolloutCard
    title="Lote clínico transaccional"
    titleIcon={<Gauge size={18} />}
    description={
      <>
        Monitoreo de ejecuciones transaccionales. Un fallo o una paridad no confirmada reinicia la
        racha sin borrar la auditoría.
        {summary.parityContractVersion > 0
          ? ` Evidencia del contrato v${summary.parityContractVersion}.`
          : ''}
      </>
    }
    badge={enrichmentRecommendationCopy[summary.recommendation]}
    gridClassName="grid-cols-2 md:grid-cols-4 lg:grid-cols-6"
    metrics={[
      { label: 'Racha OK', value: summary.cleanEnforcedWrites },
      { label: 'Horas limpias', value: summary.cleanEvidenceHours },
      { label: 'Enforced', value: summary.enforcedWrites },
      { label: 'Fallas', value: summary.failureCount },
      { label: 'Bloqueos', value: summary.blockedCount },
      { label: 'Permisos denegados', value: summary.permissionDeniedCount },
      { label: 'Horas auditadas', value: summary.evidenceHours },
    ]}
    footer={
      <p className="mt-2 text-xs opacity-70">
        La racha muestra ejecuciones sin fallos; los demás contadores conservan la auditoría del
        contrato.
      </p>
    }
  />
);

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
