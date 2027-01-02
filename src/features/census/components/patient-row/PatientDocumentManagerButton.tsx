import React from 'react';
import clsx from 'clsx';
import { Folder, Loader2 } from 'lucide-react';

const tones = {
  clinical: 'text-medical-700 hover:bg-medical-50',
  laboratory: 'text-emerald-700 hover:bg-emerald-50',
  radiology: 'text-violet-700 hover:bg-violet-50',
  documents: 'text-indigo-700 hover:bg-indigo-50',
};

interface ClinicalActionButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  title: string;
  hint?: string;
  tone: keyof typeof tones;
  loading?: boolean;
  muted?: boolean;
  badge?: number;
}

/** Local patient actions only. Callers own identity, permissions and request lifecycles. */
export const ClinicalActionButton: React.FC<ClinicalActionButtonProps> = ({
  label,
  title,
  hint,
  tone,
  loading = false,
  muted = false,
  badge,
  disabled,
  children,
  className,
  onClick,
  ...props
}) => (
  <button
    {...props}
    type="button"
    title={hint ? undefined : title}
    aria-label={label}
    aria-busy={loading || undefined}
    disabled={disabled || loading}
    onClick={event => {
      event.stopPropagation();
      onClick?.(event);
    }}
    className={clsx(
      'group relative inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-transparent transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:bg-transparent disabled:text-slate-400',
      tones[tone],
      className
    )}
  >
    <span
      aria-hidden="true"
      className={clsx(
        'inline-flex [&>svg]:size-3.5 [&>svg]:stroke-2',
        muted && !loading && 'opacity-40 group-hover:opacity-100 group-focus-visible:opacity-100'
      )}
    >
      {loading ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : children}
    </span>
    {!loading && badge !== undefined && badge > 0 && (
      <span
        aria-hidden="true"
        className="absolute -right-1 -top-1 flex min-h-4 min-w-4 items-center justify-center rounded-full bg-teal-700 px-1 text-xs font-bold leading-none text-white ring-2 ring-white"
      >
        {badge > 99 ? '99+' : badge}
      </span>
    )}
    {hint && !loading && (
      <span
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-1/2 top-full z-50 mt-1 w-max max-w-40 -translate-x-1/2 rounded-md border border-slate-200 bg-slate-900 px-2 py-1 text-xs font-medium leading-tight text-white opacity-0 shadow-md transition-opacity group-hover:visible group-hover:opacity-100 group-focus:visible group-focus:opacity-100"
      >
        {hint}
      </span>
    )}
  </button>
);

interface PatientDocumentManagerButtonProps {
  patientName: string;
  count: number | null;
  loading?: boolean;
  onOpen: () => void;
}

export const PatientDocumentManagerButton: React.FC<PatientDocumentManagerButtonProps> = ({
  patientName,
  count,
  loading = false,
  onOpen,
}) => {
  const quantity =
    count === null
      ? 'cantidad no disponible'
      : count === 0
        ? 'sin archivos'
        : String(count) + (count === 1 ? ' archivo' : ' archivos');
  const title = loading
    ? 'Cargando documentos de ' + patientName
    : 'Abrir Gestor documental de ' + patientName + '; ' + quantity;

  return (
    <ClinicalActionButton
      tone="documents"
      label={title}
      title={title}
      hint="Documentos"
      loading={loading}
      muted={count === 0}
      badge={count ?? undefined}
      onClick={onOpen}
    >
      <Folder />
    </ClinicalActionButton>
  );
};
