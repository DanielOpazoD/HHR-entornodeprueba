import React from 'react';
import { Baby, User, Users } from 'lucide-react';
import clsx from 'clsx';
import type { DischargeTarget } from '@/types/movements';

interface DischargeTargetSelectorProps {
  target: DischargeTarget;
  onChange: (target: DischargeTarget) => void;
}

const TARGET_OPTIONS: ReadonlyArray<{
  value: DischargeTarget;
  label: string;
  icon: React.FC<{ size?: number; 'aria-hidden'?: boolean }>;
}> = [
  { value: 'mother', label: 'Solo Madre', icon: User },
  { value: 'baby', label: 'Solo RN', icon: Baby },
  { value: 'both', label: 'Ambos', icon: Users },
];

export const DischargeTargetSelector: React.FC<DischargeTargetSelectorProps> = ({
  target,
  onChange,
}) => (
  <fieldset className="space-y-1.5">
    <legend className="block text-[11px] font-medium text-slate-600">¿A quién dar de alta?</legend>
    <div className="grid grid-cols-3 gap-1 rounded-lg border border-slate-200 bg-slate-50/70 p-0.5">
      {TARGET_OPTIONS.map(({ value, label, icon: Icon }) => {
        const selected = target === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(value)}
            className={clsx(
              'flex items-center justify-center gap-1.5 rounded-md px-2 py-2 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
              selected
                ? 'bg-white font-semibold text-teal-800 shadow-xs ring-1 ring-teal-600/20'
                : 'text-slate-600 hover:text-slate-800'
            )}
          >
            <Icon size={14} aria-hidden={true} />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
    {target === 'mother' && (
      <p className="rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
        El RN pasará a ser el paciente principal de esta cama.
      </p>
    )}
    {target === 'baby' && (
      <p className="rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600">
        La madre permanecerá en la cama. La Cuna RN se retirará de esta cama y quedará registrada
        como alta asociada.
      </p>
    )}
  </fieldset>
);
