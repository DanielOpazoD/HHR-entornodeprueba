/** The copy icon: asks what to copy, copies it and answers with a check in its place. */
import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { writePrivateClipboardText } from '@/shared/runtime/browserClipboardRuntime';
import { IconAction } from './vitalsUi';

export interface CopyOption {
  label: string;
  /** `null` while it is still being read. */
  text: string | null;
}

export const CopyMenu: React.FC<{
  label: string;
  options: readonly CopyOption[];
  /** Lets the window read what the longest option needs. */
  onOpen: () => void;
}> = ({ label, options, onOpen }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [result, setResult] = useState<'done' | 'failed' | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const menuId = useId();
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!isOpen) return;
    host.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!host.current?.contains(event.target as Node)) setIsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [isOpen]);
  const close = () => {
    setIsOpen(false);
    host.current?.querySelector('button')?.focus();
  };
  const copy = async (text: string) => {
    close();
    let next: 'done' | 'failed' = 'done';
    try {
      await writePrivateClipboardText(text);
    } catch {
      next = 'failed';
    }
    clearTimeout(timer.current);
    setResult(next);
    timer.current = setTimeout(() => setResult(null), 2500);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!isOpen) return;
    if (event.key === 'Escape') {
      // Only the menu closes, not the window.
      event.stopPropagation();
      close();
      return;
    }
    const items = [...(host.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: current + 1,
      ArrowUp: current - 1 + items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next % items.length]?.focus();
  };
  return (
    <div
      ref={host}
      className="relative inline-flex items-center"
      onKeyDown={onKeyDown}
      onBlur={event => {
        if (event.relatedTarget && !host.current?.contains(event.relatedTarget)) setIsOpen(false);
      }}
    >
      <IconAction
        label={label}
        icon={result === 'done' ? Check : Copy}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onClick={() => {
          setResult(null);
          if (!isOpen) onOpen();
          setIsOpen(!isOpen);
        }}
      />
      <span
        role="status"
        className={result === 'failed' ? 'px-1 text-[11px] text-amber-800' : 'sr-only'}
      >
        {result === 'done' ? 'Copiado' : result === 'failed' ? 'No se pudo copiar' : ''}
      </span>
      {isOpen && (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          className="absolute bottom-full right-0 z-20 mb-1 min-w-44 rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
        >
          {options.map(option => (
            <button
              key={option.label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={option.text === null}
              onClick={() => {
                if (option.text !== null) void copy(option.text);
              }}
              className="flex h-8 w-full items-center justify-between gap-3 whitespace-nowrap px-3 text-left text-[12px] text-slate-700 hover:bg-slate-50 focus-visible:bg-slate-100 focus-visible:outline-none aria-disabled:text-slate-500 [@media(pointer:coarse)]:h-11"
            >
              {option.label}
              {option.text === null && <small className="text-[11px]">Leyendo…</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
