/**
 * Summary cards for the census "Scores" detail modal: one card per scale (Braden UPP · Downton falls
 * · CUDYR) with a colored left accent, the big score number colored by risk level, a risk badge and a
 * reapplication countdown pill. Extracted from `ScoresDetailModal` to keep each module small.
 */

import React from 'react';
import clsx from 'clsx';
import { Bandage, CalendarClock, Footprints, ClipboardList } from 'lucide-react';
import type {
  BradenCellModel,
  CudyrCellModel,
  DowntonCellModel,
} from '@/features/census/controllers/evaluationScoresCellController';
import type { BradenRiskLevel } from '@/types/domain/evaluationScores';
import { formatClinicalDayMonthYear } from '@/utils/clinicalTimeFormat';
import { readClinicalTimestamp } from '@/utils/clinicalTimeZone';

/** One risk-level's visual tokens, in the same tone as the census Scores chip. */
export interface LevelTokens {
  chip: string;
  accent: string;
  number: string;
  dot: string;
  soft: string;
  label: string;
}

export const LEVEL_TOKENS: Record<BradenRiskLevel, LevelTokens> = {
  bajo: {
    chip: 'bg-emerald-50 text-emerald-700',
    accent: 'border-l-emerald-400',
    number: 'text-emerald-600',
    dot: 'bg-emerald-500',
    soft: 'bg-emerald-50 text-emerald-700',
    label: 'Riesgo bajo',
  },
  medio: {
    chip: 'bg-amber-50 text-amber-700',
    accent: 'border-l-amber-400',
    number: 'text-amber-600',
    dot: 'bg-amber-500',
    soft: 'bg-amber-50 text-amber-700',
    label: 'Riesgo medio',
  },
  alto: {
    chip: 'bg-red-50 text-red-700',
    accent: 'border-l-red-400',
    number: 'text-red-600',
    dot: 'bg-red-500',
    soft: 'bg-red-50 text-red-700',
    label: 'Riesgo alto',
  },
};

export const NEUTRAL_TOKENS: LevelTokens = {
  chip: 'bg-slate-100 text-slate-600',
  accent: 'border-l-slate-300',
  number: 'text-slate-700',
  dot: 'bg-slate-400',
  soft: 'bg-slate-50 text-slate-600',
  label: 'Sin interpretación',
};

// CUDYR category band → color (A highest acuity → D lowest), matching the census cell chip.
export const CUDYR_BAND: Record<
  'A' | 'B' | 'C' | 'D',
  { chip: string; accent: string; number: string }
> = {
  A: { chip: 'bg-rose-100 text-rose-800', accent: 'border-l-rose-400', number: 'text-rose-700' },
  B: {
    chip: 'bg-amber-100 text-amber-800',
    accent: 'border-l-amber-400',
    number: 'text-amber-700',
  },
  C: { chip: 'bg-sky-100 text-sky-800', accent: 'border-l-sky-400', number: 'text-sky-700' },
  D: {
    chip: 'bg-emerald-100 text-emerald-800',
    accent: 'border-l-emerald-400',
    number: 'text-emerald-700',
  },
};

export const tokensFor = (level: BradenRiskLevel | null): LevelTokens =>
  level ? LEVEL_TOKENS[level] : NEUTRAL_TOKENS;

const formatCudyrTime = (value?: string): string =>
  value ? (readClinicalTimestamp(value)?.hhmm ?? '') : '';

/** Reapplication timing stays factual without an alarm color or icon. */
const ReapplyPill: React.FC<{ label: string }> = ({ label }) => (
  <span className="inline-flex items-center gap-1 rounded-md bg-slate-50 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">
    <CalendarClock size={11} />
    {label}
  </span>
);

interface ScoreCardProps {
  icon: React.ReactNode;
  name: string;
  sub: string;
  value: string;
  valueClass: string;
  accentClass: string;
  badge: React.ReactNode;
  recordedDate: string;
  applicationDate?: string;
  applicationArchived?: boolean;
  footer?: React.ReactNode;
}

/** One summary card: colored left accent, big value, risk badge, reapplication footer. */
const ScoreCard: React.FC<ScoreCardProps> = ({
  icon,
  name,
  sub,
  value,
  valueClass,
  accentClass,
  badge,
  recordedDate,
  applicationDate,
  applicationArchived = false,
  footer,
}) => (
  <div
    className={clsx(
      'grid min-w-[150px] flex-1 grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg border border-slate-200 border-l-4 bg-white p-2.5',
      accentClass
    )}
  >
    <div className="col-start-2 row-start-1 flex items-start justify-between gap-2">
      <div className="flex items-center gap-1.5 text-slate-600">
        {icon}
        <div className="leading-tight">
          <div className="text-xs font-semibold text-slate-700">{name}</div>
          <div className="text-[10px] text-slate-400">{sub}</div>
        </div>
      </div>
      {badge}
    </div>
    <div className="col-start-1 row-span-2 row-start-1 flex items-center gap-1.5">
      <span className={clsx('text-3xl font-bold tabular-nums', valueClass)}>{value}</span>
    </div>
    {applicationDate && (applicationDate !== recordedDate || applicationArchived) ? (
      <div className="col-start-2 space-y-0.5 text-[10px] text-slate-500">
        <div>Resultado vigente del {formatClinicalDayMonthYear(recordedDate)}</div>
        <div>
          Última aplicación {formatClinicalDayMonthYear(applicationDate)}
          {applicationArchived ? ' · oculta del resumen rápido' : ''}
        </div>
      </div>
    ) : (
      <div className="col-start-2 text-[10px] text-slate-500">
        Realizada el {formatClinicalDayMonthYear(recordedDate)}
      </div>
    )}
    {footer && <div className="col-span-2">{footer}</div>}
  </div>
);

const Badge: React.FC<{ className: string; children: React.ReactNode }> = ({
  className,
  children,
}) => (
  <span
    className={clsx(
      'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-semibold',
      className
    )}
  >
    {children}
  </span>
);

export const BradenCard: React.FC<{ braden: BradenCellModel }> = ({ braden }) => {
  const t = tokensFor(braden.displayLevel);
  return (
    <ScoreCard
      icon={<Bandage size={16} />}
      name="Braden"
      sub="Riesgo UPP"
      value={String(braden.total)}
      valueClass={t.number}
      accentClass={t.accent}
      badge={<Badge className={t.chip}>{braden.severityLabel}</Badge>}
      recordedDate={braden.entry.recordedDate}
      applicationDate={braden.application.recordedDate}
      applicationArchived={braden.application.archived}
      footer={braden.countdownLabel ? <ReapplyPill label={braden.countdownLabel} /> : undefined}
    />
  );
};

export const DowntonCard: React.FC<{ downton: DowntonCellModel }> = ({ downton }) => {
  const t = tokensFor(downton.displayLevel);
  return (
    <ScoreCard
      icon={<Footprints size={16} />}
      name="Downton"
      sub="Riesgo de caídas"
      value={String(downton.total)}
      valueClass={t.number}
      accentClass={t.accent}
      badge={<Badge className={t.chip}>{downton.severityLabel || 'Sin interpretación'}</Badge>}
      recordedDate={downton.entry.recordedDate}
      applicationDate={downton.application.recordedDate}
      applicationArchived={downton.application.archived}
      footer={
        downton.reapplication && downton.countdownLabel ? (
          <ReapplyPill label={downton.countdownLabel} />
        ) : undefined
      }
    />
  );
};

export const CudyrCard: React.FC<{ cudyr: CudyrCellModel }> = ({ cudyr }) => {
  const t = cudyr.band
    ? CUDYR_BAND[cudyr.band]
    : { chip: NEUTRAL_TOKENS.chip, accent: NEUTRAL_TOKENS.accent, number: NEUTRAL_TOKENS.number };
  return (
    <ScoreCard
      icon={<ClipboardList size={16} />}
      name="CUDYR"
      sub="Riesgo y dependencia"
      value={cudyr.category}
      valueClass={t.number}
      accentClass={t.accent}
      badge={<Badge className={t.chip}>{cudyr.entry.source || 'Fuente no informada'}</Badge>}
      recordedDate={cudyr.entry.recordedDate}
      footer={
        cudyr.entry.author || cudyr.entry.authorRole || cudyr.entry.recordedAt ? (
          <div className="text-[10px] text-slate-500">
            {[formatCudyrTime(cudyr.entry.recordedAt), cudyr.entry.author, cudyr.entry.authorRole]
              .filter(Boolean)
              .join(' · ')}
          </div>
        ) : undefined
      }
    />
  );
};
