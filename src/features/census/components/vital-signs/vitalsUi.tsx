import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Check, type LucideIcon } from 'lucide-react';
import { writePrivateClipboardText } from '@/shared/runtime/browserClipboardRuntime';

const FOCUS =
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 [@media(pointer:coarse)]:h-11';

/** A small field among the text of the window. */
export const FIELD =
  'h-7 rounded-md border border-slate-300 bg-white px-1 text-[12px] text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 [@media(pointer:coarse)]:h-11';

/** Tab, period, filter or split: one look for every choice of the window. */
export const ChoiceButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & { selected: boolean }
> = ({ selected, className, ...props }) => (
  <button
    type="button"
    {...props}
    className={clsx(
      'h-7 shrink-0 whitespace-nowrap rounded-md px-2.5 text-[12px] font-semibold transition-colors disabled:cursor-default disabled:opacity-50',
      FOCUS,
      selected ? 'hhr-selected' : 'text-slate-600 hover:bg-slate-50',
      className
    )}
  />
);

export const TextAction: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({
  className,
  ...props
}) => (
  <button
    type="button"
    {...props}
    className={clsx(
      'rounded font-semibold text-[#005f5a] hover:underline disabled:opacity-50 disabled:no-underline',
      FOCUS,
      className
    )}
  />
);

const ICON = clsx(
  'inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded-md text-slate-600 transition-colors hover:bg-slate-100 hover:text-[#005f5a] disabled:opacity-50 [@media(pointer:coarse)]:min-w-11',
  FOCUS
);

/** An action shown by its icon alone; `label` is its name for the pointer and the screen reader. */
export const IconAction: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: LucideIcon }
> = ({ label, icon: Icon, className, ...props }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    {...props}
    className={clsx(ICON, className)}
  >
    <Icon size={16} aria-hidden="true" />
  </button>
);

/** Runs an action and shows its result in the button itself, so nothing covers the values. */
export const FeedbackButton: React.FC<{
  label: string;
  done: string;
  failed: string;
  action: () => Promise<void>;
  className?: string;
  disabled?: boolean;
  title?: string;
  /** Shown in place of the label; only a failure is written out. */
  icon?: LucideIcon;
}> = ({ label, done, failed, action, className, disabled, title, icon }) => {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const run = async () => {
    let result = done;
    try {
      await action();
    } catch {
      result = failed;
    }
    clearTimeout(timer.current);
    setText(result);
    timer.current = setTimeout(() => setText(null), 2500);
  };
  const hasFailed = text === failed;
  const Icon = icon && (text !== null && text !== label && !hasFailed ? Check : icon);
  return (
    <button
      type="button"
      title={title ?? (icon && label)}
      disabled={disabled}
      onClick={() => void run()}
      className={icon ? clsx(ICON, className) : className}
    >
      {Icon && !hasFailed && <Icon size={16} aria-hidden="true" />}
      <span
        aria-live="polite"
        className={icon && (hasFailed ? 'px-1 text-[11px] text-amber-800' : 'sr-only')}
      >
        {text ?? label}
      </span>
    </button>
  );
};

export const CopyButton: React.FC<{
  label: string;
  text: string;
  className?: string;
  title?: string;
  icon?: LucideIcon;
}> = ({ label, text, className, title, icon }) => (
  <FeedbackButton
    label={label}
    done="Copiado"
    failed="No se pudo copiar"
    action={() => writePrivateClipboardText(text)}
    className={className}
    title={title}
    icon={icon}
  />
);

/** Width of an element, for charts drawn at their real size. */
export const useElementWidth = (): [React.RefObject<HTMLDivElement | null>, number] => {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(680);
  React.useLayoutEffect(() => {
    const host = ref.current;
    if (!host) return;
    const measure = (): void => {
      if (host.clientWidth) setWidth(Math.max(240, host.clientWidth));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
};
