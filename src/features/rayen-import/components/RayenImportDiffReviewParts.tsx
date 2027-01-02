import React from 'react';
import { CheckCircle2, CircleHelp, CircleMinus } from 'lucide-react';
import type {
  PendingDischargeVerification,
  DischargeVerificationState,
} from '../contracts/censusImportDiff';

/** ISO "YYYY-MM-DD" → "DD-MM-YYYY" for display in the sync dialog. */
export const ddmmyyyy = (iso?: string): string => {
  const match = (iso ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : (iso ?? '');
};

export const Section: React.FC<{
  title: string;
  count: number;
  confirmedDischarges?: boolean;
  children: React.ReactNode;
}> = ({ title, count, confirmedDischarges, children }) => {
  if (count === 0) return null;
  return (
    <section className="mt-3 first:mt-0">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <h4 className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
          {title}
          <span className="rounded bg-slate-100 px-1.5 text-[11px] tabular-nums text-slate-600">
            {count}
          </span>
        </h4>
        {confirmedDischarges && (
          <span
            className="inline-flex items-center gap-1 text-[11px] font-medium leading-4 text-teal-700"
            title="Egreso hospitalario confirmado"
          >
            <CheckCircle2 size={13} role="img" aria-label="Confirmado" />
            Egreso médico y de enfermería
          </span>
        )}
      </div>
      <ul className="divide-y divide-slate-100 text-[13px] leading-5 text-slate-700 [overflow-wrap:anywhere]">
        {children}
      </ul>
    </section>
  );
};

export const MovementRow = ({ bed, children }: { bed: string; children: React.ReactNode }) => (
  <li className="flex items-baseline gap-2 py-1">
    <span className="min-w-12 max-w-[45%] shrink-0 rounded bg-slate-50 px-1.5 text-center text-xs font-semibold leading-5 tabular-nums text-slate-700">
      {bed}
    </span>
    <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
  </li>
);

const verificationPresentation: Record<
  DischargeVerificationState,
  { Icon: typeof CheckCircle2; className: string; suffix: string }
> = {
  confirmed: {
    Icon: CheckCircle2,
    className: 'text-teal-700',
    suffix: 'confirmado',
  },
  'not-detected': {
    Icon: CircleMinus,
    className: 'text-slate-600',
    suffix: 'no detectado',
  },
  unknown: {
    Icon: CircleHelp,
    className: 'text-slate-500',
    suffix: 'sin dato',
  },
};

export const VerificationBadges: React.FC<{ verification: PendingDischargeVerification }> = ({
  verification,
}) => {
  const items = [
    ['Egreso médico', verification.medicalEpicrisis],
    ['Egreso de enfermería', verification.nursingEpicrisis],
    ['Egreso hospitalario', verification.hospitalDischarge],
  ] as const;
  return (
    <div
      className="mt-1 flex flex-wrap gap-x-2.5 gap-y-1"
      role="group"
      aria-label="Estado de los egresos"
    >
      {items.map(([label, state]) => {
        const { Icon, className, suffix } = verificationPresentation[state];
        return (
          <span
            key={label}
            className={`inline-flex items-center gap-1 text-[11px] leading-4 ${className}`}
            title={`${label}: ${suffix}`}
          >
            <Icon size={13} aria-hidden="true" />
            <span>{label}</span>
            <span className="sr-only">: {suffix}</span>
          </span>
        );
      })}
    </div>
  );
};
