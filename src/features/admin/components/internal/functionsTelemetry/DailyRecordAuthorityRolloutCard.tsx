import React from 'react';
import { AlertTriangle, CheckCircle2, ShieldCheck } from 'lucide-react';
import type {
  DailyRecordAuthorityRolloutRecommendation,
  DailyRecordAuthorityRolloutSummary,
} from '@/features/admin/types/functionsTelemetry';
import { formatTimestamp } from '@/utils/dateDisplayUtils';
import { TelemetryRolloutCard, type TelemetryRolloutBadge } from './TelemetryRolloutCard';

interface Props {
  summary: DailyRecordAuthorityRolloutSummary;
}

const recommendationCopy: Record<DailyRecordAuthorityRolloutRecommendation, TelemetryRolloutBadge> =
  {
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

const formatDate = (iso?: string) =>
  iso
    ? (formatTimestamp(iso, {
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }) ?? iso)
    : '-';

export const DailyRecordAuthorityRolloutCard: React.FC<Props> = ({ summary }) => (
  <TelemetryRolloutCard
    title="Autoridad censo diario"
    titleIcon={<ShieldCheck size={18} />}
    description="Resumen operativo de validación y escritura autoritativa del censo diario."
    badge={recommendationCopy[summary.recommendation]}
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
          Última señal: <strong className="font-semibold">{formatDate(summary.lastEntryAt)}</strong>
        </span>
      </div>
    }
  />
);
