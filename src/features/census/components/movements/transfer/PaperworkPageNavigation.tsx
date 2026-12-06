import { ChevronLeft, ChevronRight } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import type { PaperworkPage } from './transferPaperworkPages';

interface Props {
  pages: readonly PaperworkPage[];
  current: PaperworkPage;
  onSelect: (page: PaperworkPage) => void;
}

export function PaperworkPageNavigation({ pages, current, onSelect }: Props) {
  if (pages.length === 1)
    return (
      <p className="text-sm text-slate-700">
        <span className="text-xs text-slate-600">Sección</span>
        <br />
        {current.label}
      </p>
    );
  const index = pages.indexOf(current);
  const go = (next: number) => {
    if (pages[next]) onSelect(pages[next]);
  };
  return (
    <div className="flex min-w-0 items-end gap-2">
      <label className="grid min-w-0 flex-1 gap-1 text-xs font-semibold text-slate-600">
        Sección
        <select
          aria-label="Sección"
          name="paperwork-section"
          value={current.id}
          onChange={event => go(event.currentTarget.selectedIndex)}
          className="h-10 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm font-semibold text-slate-900"
        >
          {pages.map(page => (
            <option key={page.id} value={page.id}>
              {page.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex h-10 shrink-0 items-center rounded-lg border border-slate-200 bg-white">
        <button
          type="button"
          aria-label="Sección anterior"
          title="Sección anterior"
          disabled={index === 0}
          className={buttonClassName('ghost', 'icon')}
          onClick={() => go(index - 1)}
        >
          <ChevronLeft size={17} />
        </button>
        <span
          className="text-xs font-medium tabular-nums text-slate-600"
          aria-label={`Sección ${index + 1} de ${pages.length}`}
        >
          {index + 1}/{pages.length}
        </span>
        <button
          type="button"
          aria-label="Sección siguiente"
          title="Sección siguiente"
          disabled={index >= pages.length - 1}
          className={buttonClassName('ghost', 'icon')}
          onClick={() => go(index + 1)}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </div>
  );
}
