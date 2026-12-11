import React from 'react';
import clsx from 'clsx';
import { CheckCircle2 } from 'lucide-react';

interface MovementFinalStateNoticeProps {
  children: React.ReactNode;
  tone: 'emerald' | 'blue';
}

const resolveToneClassName = (tone: MovementFinalStateNoticeProps['tone']): string =>
  tone === 'blue'
    ? 'border-slate-200 bg-slate-50 text-slate-700'
    : 'border-teal-200/80 bg-teal-50/50 text-teal-900';

const resolveIconClassName = (tone: MovementFinalStateNoticeProps['tone']): string =>
  tone === 'blue' ? 'text-teal-700' : 'text-teal-700';

export const MovementFinalStateNotice: React.FC<MovementFinalStateNoticeProps> = ({
  children,
  tone,
}) => (
  <div
    className={clsx(
      'rounded-lg border px-3 py-2 flex items-start gap-2',
      resolveToneClassName(tone)
    )}
  >
    <CheckCircle2 size={15} className={clsx('mt-0.5 shrink-0', resolveIconClassName(tone))} />
    <div className="space-y-0.5">
      <p className="text-[11px] font-semibold text-slate-700">Estado final</p>
      <p className="text-xs leading-relaxed text-slate-600">{children}</p>
    </div>
  </div>
);
