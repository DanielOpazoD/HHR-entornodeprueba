import { Loader2, Printer } from 'lucide-react';

interface RequestPrintButtonProps {
  onPrint: () => void;
  label?: string;
  busyLabel?: string;
  disabled?: boolean;
}

export const RequestPrintButton = ({
  onPrint,
  label = 'Imprimir',
  busyLabel,
  disabled,
}: RequestPrintButtonProps) => {
  const text = busyLabel || label;
  return (
    <button
      type="button"
      onClick={onPrint}
      disabled={disabled || !!busyLabel}
      aria-label={text}
      aria-busy={!!busyLabel}
      title={text}
      className="inline-flex h-8 items-center gap-1.5 rounded-md bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 disabled:opacity-60 aria-busy:cursor-wait"
    >
      {busyLabel ? (
        <Loader2 size={14} className="motion-safe:animate-spin" aria-hidden="true" />
      ) : (
        <Printer size={14} aria-hidden="true" />
      )}
      <span className="hidden sm:inline">{text}</span>
    </button>
  );
};
