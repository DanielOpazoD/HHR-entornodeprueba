/**
 * MinsalKPICards Component
 * Displays key MINSAL/DEIS performance indicators in card format
 */

import React from 'react';
import { Bed, TrendingUp, Calendar, Users, Activity, RefreshCw } from 'lucide-react';
import type { MinsalStatistics } from '@/types/domain/minsal';
import { resolveAnalyticsPresentationCopy } from '@/features/analytics/controllers/minsalAnalyticsPresentationController';

interface MinsalKPICardsProps {
  stats: MinsalStatistics;
}

interface KPICardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  icon: React.ReactNode;
  tone: 'teal' | 'neutral' | 'warning' | 'danger';
}

const toneClasses: Record<KPICardProps['tone'], { value: string; icon: string }> = {
  teal: {
    value: 'text-teal-700',
    icon: 'bg-teal-50 text-teal-700',
  },
  neutral: {
    value: 'text-slate-900',
    icon: 'bg-slate-100 text-slate-600',
  },
  warning: {
    value: 'text-amber-700',
    icon: 'bg-amber-50 text-amber-700',
  },
  danger: {
    value: 'text-rose-700',
    icon: 'bg-rose-50 text-rose-700',
  },
};

const KPICard: React.FC<KPICardProps> = ({ title, value, subtitle, icon, tone }) => {
  const colors = toneClasses[tone];

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-600">{title}</span>
        <div className={`rounded-lg p-1.5 ${colors.icon}`}>{icon}</div>
      </div>
      <div className={`text-2xl font-semibold tabular-nums ${colors.value}`}>{value}</div>
      {subtitle && <div className="mt-1 text-[11px] leading-snug text-slate-500">{subtitle}</div>}
    </div>
  );
};

export const MinsalKPICards: React.FC<MinsalKPICardsProps> = ({ stats }) => {
  const copy = resolveAnalyticsPresentationCopy();

  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
      <KPICard
        title={copy.periodOccupancyTitle}
        value={`${stats.tasaOcupacion}%`}
        subtitle={copy.periodOccupancySubtitle}
        icon={<Bed className="h-4 w-4" />}
        tone="teal"
      />

      <KPICard
        title={copy.periodStayTitle}
        value={`${stats.promedioDiasEstada.toFixed(2)}d`}
        subtitle={copy.periodStaySubtitle}
        icon={<Calendar className="h-4 w-4" />}
        tone="neutral"
      />

      <KPICard
        title={copy.periodDischargesTitle}
        value={stats.egresosTotal}
        subtitle={`${copy.periodDischargesSubtitle} · ${stats.egresosVivos} vivos, ${stats.egresosTraslados} trasl.`}
        icon={<Users className="h-4 w-4" />}
        tone="neutral"
      />

      <KPICard
        title={copy.periodMortalityTitle}
        value={`${stats.mortalidadHospitalaria}%`}
        subtitle={`${copy.periodMortalitySubtitle} · ${stats.egresosFallecidos} fallecidos`}
        icon={<Activity className="h-4 w-4" />}
        tone={stats.mortalidadHospitalaria > 5 ? 'danger' : 'warning'}
      />

      <KPICard
        title={copy.periodRotationTitle}
        value={stats.indiceRotacion ?? 0}
        subtitle={copy.periodRotationSubtitle}
        icon={<RefreshCw className="h-4 w-4" />}
        tone="neutral"
      />

      <KPICard
        title={copy.periodBedDaysTitle}
        value={stats.diasCamaOcupados}
        subtitle={`${copy.periodBedDaysSubtitle} · ${stats.diasCamaDisponibles} disponibles`}
        icon={<TrendingUp className="h-4 w-4" />}
        tone="neutral"
      />
    </div>
  );
};

export default MinsalKPICards;
