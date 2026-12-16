import { ChevronsDown, ChevronsUp } from 'lucide-react';

export const StaffMoreOptionsButton = ({
  expanded,
  count,
  label,
  onClick,
}: {
  expanded: boolean;
  count: number;
  label: string;
  onClick: () => void;
}) =>
  count > 0 ? (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      aria-label={`${expanded ? 'Ocultar' : 'Mostrar'} nombres menos usados de ${label}`}
      title={`${expanded ? 'Ocultar' : 'Mostrar'} ${count} nombres menos usados · últimos 90 censos locales`}
      className="absolute top-1/2 -translate-y-1/2 right-0 inline-flex size-6 items-center justify-center rounded-r-md text-slate-500/80 hover:bg-slate-100 hover:text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
    >
      {expanded ? (
        <ChevronsUp size={10} strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <ChevronsDown size={10} strokeWidth={1.75} aria-hidden="true" />
      )}
    </button>
  ) : null;
