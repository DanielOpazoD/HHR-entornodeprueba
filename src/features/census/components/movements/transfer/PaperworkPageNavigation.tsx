import type { KeyboardEvent } from 'react';
import type { PaperworkPage } from './transferPaperworkPages';

export type PaperworkPageStatus = 'empty' | 'filled' | 'missing';

interface Props {
  pages: readonly PaperworkPage[];
  current: PaperworkPage;
  onSelect: (page: PaperworkPage) => void;
  getPageStatus?: (page: PaperworkPage) => PaperworkPageStatus;
}

const dotClass: Record<PaperworkPageStatus, string> = {
  missing: 'border-red-600 bg-red-500',
  filled: 'border-blue-600 bg-blue-600',
  empty: 'border-slate-300 bg-white',
};

export function PaperworkPageNavigation({ pages, current, onSelect, getPageStatus }: Props) {
  if (pages.length <= 1) return null;

  const index = pages.indexOf(current);
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, pageIndex: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const delta = event.key === 'ArrowRight' ? 1 : -1;
    const next = (pageIndex + delta + pages.length) % pages.length;
    const target = pages[next];
    if (target) onSelect(target);
  };

  return (
    <div
      role="tablist"
      aria-label="Secciones del formulario"
      className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-2"
    >
      {pages.map((page, pageIndex) => {
        const selected = pageIndex === index;
        const status = getPageStatus?.(page) ?? 'empty';
        return (
          <button
            key={page.id}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(page)}
            onKeyDown={event => handleKeyDown(event, pageIndex)}
            className={
              selected
                ? 'inline-flex items-center gap-1.5 rounded-full border border-blue-600 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600'
                : 'inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600'
            }
          >
            {getPageStatus && (
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full border ${dotClass[status]}`}
              />
            )}
            <span>{page.label}</span>
          </button>
        );
      })}
    </div>
  );
}
