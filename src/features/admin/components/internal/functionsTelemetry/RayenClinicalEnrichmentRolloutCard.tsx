import React from 'react';
import { AlertTriangle, Gauge, ShieldCheck } from 'lucide-react';
import type {
  RayenClinicalEnrichmentRolloutRecommendation,
  RayenClinicalEnrichmentRolloutSummary,
} from '@/features/admin/types/functionsTelemetry';
import { TelemetryRolloutCard, type TelemetryRolloutBadge } from './TelemetryRolloutCard';

interface Props {
  summary: RayenClinicalEnrichmentRolloutSummary;
}

const recommendationCopy: Record<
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

export const RayenClinicalEnrichmentRolloutCard: React.FC<Props> = ({ summary }) => (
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
    badge={recommendationCopy[summary.recommendation]}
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
