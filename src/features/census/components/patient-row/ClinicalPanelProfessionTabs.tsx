import React from 'react';
import clsx from 'clsx';
import type { EvolutionProfession } from '@/features/rayen-import/clinical-panel';

const professions = [
  { key: 'medical', label: 'Médico' },
  { key: 'nursing', label: 'Enfermería' },
  { key: 'other', label: 'Otros' },
] as const;

export const ClinicalPanelProfessionTabs: React.FC<{
  selected: EvolutionProfession;
  onSelect: (value: EvolutionProfession) => void;
  count: (value: EvolutionProfession) => number;
  view: 'notes' | 'handoffs';
  onViewChange: (view: 'notes' | 'handoffs') => void;
  notesCount: number;
  handoffsCount: number;
  children: React.ReactNode;
}> = ({ selected, onSelect, count, view, onViewChange, notesCount, handoffsCount, children }) => (
  <div
    className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-slate-200 bg-slate-50 px-1.5 py-1"
    role="group"
    aria-label="Filtrar evoluciones"
  >
    {professions.map(({ key, label }) => {
      const total = count(key);
      return (
        <button
          key={key}
          type="button"
          onClick={() => onSelect(key)}
          aria-label={`${label} (${total})`}
          aria-pressed={selected === key}
          className={clsx(
            'shrink-0 rounded-md px-1 py-1 text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
            selected === key
              ? 'bg-teal-100/70 font-semibold text-teal-800'
              : 'text-slate-600 hover:bg-slate-200/60'
          )}
        >
          {label}
          {total > 0 && (
            <span className="ml-1 hidden font-medium tabular-nums sm:inline">{total}</span>
          )}
        </button>
      );
    })}
    {selected !== 'other' && (
      <div
        className="ml-0.5 flex shrink-0 items-center gap-0.5 border-l border-slate-200 pl-1"
        role="group"
        aria-label="Tipo de evolución"
      >
        {[
          { key: 'notes' as const, label: 'Notas', count: notesCount },
          { key: 'handoffs' as const, label: 'Entregas', count: handoffsCount },
        ].map(item => (
          <button
            key={item.key}
            type="button"
            onClick={() => onViewChange(item.key)}
            aria-label={`${item.label} (${item.count})`}
            aria-pressed={view === item.key}
            className={clsx(
              'shrink-0 rounded-md px-1 py-1 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
              view === item.key
                ? 'bg-white shadow-sm font-semibold text-slate-800'
                : 'text-slate-600 hover:bg-slate-200/60'
            )}
          >
            {item.label}
            {item.count > 0 && (
              <span className="ml-1 hidden font-medium tabular-nums sm:inline">{item.count}</span>
            )}
          </button>
        ))}
      </div>
    )}
    {children}
  </div>
);
