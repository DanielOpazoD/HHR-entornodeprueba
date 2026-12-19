import React from 'react';

export interface TelemetryRolloutMetric {
  label: string;
  value: number;
}

export interface TelemetryRolloutBadge {
  label: string;
  tone: string;
  icon: React.ReactNode;
}

interface TelemetryRolloutCardProps {
  title: string;
  titleIcon: React.ReactNode;
  description: React.ReactNode;
  badge: TelemetryRolloutBadge;
  metrics: readonly TelemetryRolloutMetric[];
  gridClassName: string;
  footer?: React.ReactNode;
}

export const TelemetryRolloutCard: React.FC<TelemetryRolloutCardProps> = ({
  title,
  titleIcon,
  description,
  badge,
  metrics,
  gridClassName,
  footer,
}) => (
  <section className={`rounded-2xl shadow-sm border p-4 mb-6 ${badge.tone}`}>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <div className="flex items-center gap-2">
          {titleIcon}
          <h2 className="text-sm font-bold uppercase tracking-wide">{title}</h2>
        </div>
        <p className="mt-1 text-xs opacity-75">{description}</p>
      </div>
      <div className="inline-flex items-center gap-2 self-start rounded-lg bg-white/75 px-3 py-1.5 text-xs font-bold">
        {badge.icon}
        {badge.label}
      </div>
    </div>

    <div className={`mt-4 grid gap-2 text-sm ${gridClassName}`}>
      {metrics.map(metric => (
        <div
          key={metric.label}
          className="rounded-lg border border-current/10 bg-white/70 px-3 py-2"
        >
          <div className="text-[11px] uppercase font-semibold opacity-70">{metric.label}</div>
          <div className="text-lg font-bold leading-tight">{metric.value}</div>
        </div>
      ))}
    </div>

    {footer}
  </section>
);
