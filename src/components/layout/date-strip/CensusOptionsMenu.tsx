import React, { useEffect, useId, useRef } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { useDropdownMenu } from '@/hooks/useDropdownMenu';

const ACTION_SELECTOR =
  'button[data-census-menu-action]:not(:disabled), a[data-census-menu-action]';

const firstEnabledAction = (panel: HTMLElement | null) =>
  panel?.querySelector<HTMLElement>(ACTION_SELECTOR) ?? null;

export const CensusOptionsMenu: React.FC<{ children?: React.ReactNode; disabled?: boolean }> = ({
  children,
  disabled,
}) => {
  const { isOpen, menuRef, toggle, close } = useDropdownMenu();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (isOpen) firstEnabledAction(panelRef.current)?.focus();
  }, [isOpen]);
  // Native listeners on purpose: DOM bubbling includes the entries the census portals into the
  // panel, which React would route through the census instead, and leaves out the dialogs those
  // entries portal to <body>, so Escape there never steals their focus.
  useEffect(() => {
    const root = menuRef.current;
    const onAction = (event: MouseEvent) => {
      const action = (event.target as Element).closest<HTMLElement>(ACTION_SELECTOR);
      if (action && root?.contains(action)) {
        triggerRef.current?.focus();
        close();
      }
    };
    root?.addEventListener('click', onAction);
    return () => root?.removeEventListener('click', onAction);
  }, [close, menuRef]);
  useEffect(() => {
    const root = menuRef.current;
    if (!isOpen || !root) return undefined;
    const returnToTrigger = () => {
      close();
      triggerRef.current?.focus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        returnToTrigger();
      } else if (
        event.key === 'Tab' &&
        event.shiftKey &&
        event.target === firstEnabledAction(panelRef.current)
      ) {
        event.preventDefault();
        returnToTrigger();
      }
    };
    const onFocusOut = (event: FocusEvent) => {
      if (!root.contains(event.relatedTarget as Node | null)) close();
    };
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('focusout', onFocusOut);
    return () => {
      root.removeEventListener('keydown', onKeyDown);
      root.removeEventListener('focusout', onFocusOut);
    };
  }, [close, isOpen, menuRef]);
  return (
    <div
      ref={menuRef}
      className="relative self-center"
      data-overlay-open={isOpen ? 'true' : undefined}
    >
      <button
        ref={triggerRef}
        disabled={disabled}
        type="button"
        data-testid="census-options-trigger"
        onClick={toggle}
        aria-expanded={isOpen}
        aria-controls={panelId}
        aria-label="Más opciones del censo"
        title="Más opciones del censo"
        className="hhr-toolbar-control hhr-toolbar-options inline-flex size-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-600"
      >
        <MoreHorizontal size={17} aria-hidden="true" />
      </button>
      {/* Keep owners mounted when closed so an opened modal or request is not discarded.
          Entries keep their own toolbar classes; index.css lays them out as a list here. */}
      <div
        ref={panelRef}
        id={panelId}
        hidden={!isOpen}
        role="group"
        aria-label="Opciones del censo"
        data-census-options-panel=""
        className="absolute right-0 top-full z-50 mt-1 max-h-[calc(100dvh-var(--hhr-chrome-height)-0.75rem)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg"
      >
        {children}
      </div>
    </div>
  );
};

/** A labelled part of the «⋯» panel; index.css hides it, heading included, with no action. */
export const CensusOptionsMenuSection: React.FC<{ title: string; children?: React.ReactNode }> = ({
  title,
  children,
}) => {
  const headingId = useId();
  return (
    <div role="group" aria-labelledby={headingId} data-census-menu-section="">
      <p
        id={headingId}
        className="px-2 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500"
      >
        {title}
      </p>
      {children}
    </div>
  );
};
