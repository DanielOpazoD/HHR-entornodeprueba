import { useId, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, Monitor } from 'lucide-react';
import { resolveMMRADExternalViewerLabel } from '../controllers/radiologyViewerContentController';
import './radiologyExamViewers.css';

const optionClass =
  'flex min-h-10 w-full items-center justify-between gap-3 rounded-md px-2.5 text-left text-sm font-medium text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-violet-600';

export function RadiologyExamViewers({
  viewerUrl,
  onOpenLocal,
}: {
  viewerUrl: string;
  onOpenLocal?: () => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [hasAnchoredPopover] = useState(
    () =>
      typeof HTMLElement !== 'undefined' &&
      'showPopover' in HTMLElement.prototype &&
      globalThis.CSS?.supports('position-area: block-end span-inline-end') &&
      globalThis.CSS?.supports('position-try-fallbacks: flip-block')
  );

  function close(restoreFocus = false) {
    if (hasAnchoredPopover) panel.current?.hidePopover();
    else setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  return (
    <div
      className="min-w-0"
      onBlur={event => {
        if (open && !event.currentTarget.contains(event.relatedTarget)) close();
      }}
      onKeyDown={event => {
        if (
          event.key === 'Escape' &&
          (open || (hasAnchoredPopover && panel.current?.matches(':popover-open')))
        ) {
          event.preventDefault();
          event.stopPropagation();
          close(true);
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-controls={id}
        aria-expanded={open}
        popoverTarget={hasAnchoredPopover ? id : undefined}
        onClick={hasAnchoredPopover ? undefined : () => setOpen(value => !value)}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-violet-50 px-2.5 text-xs font-semibold text-violet-800 hover:bg-violet-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-600"
      >
        <Monitor size={14} aria-hidden="true" />
        Ver imágenes
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      <div
        ref={panel}
        id={id}
        role="group"
        aria-label="Visualizadores de imágenes"
        popover={hasAnchoredPopover ? 'auto' : undefined}
        hidden={!hasAnchoredPopover && !open}
        onToggle={hasAnchoredPopover ? event => setOpen(event.newState === 'open') : undefined}
        className="radiology-viewer-options w-56 max-w-full space-y-0.5 rounded-lg border border-slate-200 bg-white p-1 shadow-md"
      >
        <a
          href={viewerUrl}
          target="_blank"
          rel="noopener noreferrer"
          title="Abre en otra pestaña"
          className={optionClass}
          onClick={() => close(true)}
        >
          {resolveMMRADExternalViewerLabel(viewerUrl)}
          <ExternalLink size={14} className="shrink-0 text-slate-500" aria-hidden="true" />
        </a>
        {onOpenLocal && (
          <button
            type="button"
            className={optionClass}
            onClick={() => {
              close(true);
              onOpenLocal();
            }}
          >
            Visualizador local
            <Monitor size={14} className="shrink-0 text-slate-500" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
