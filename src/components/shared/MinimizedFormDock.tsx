import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Maximize2, X } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

const MINIMIZED_TRAY_ID = 'hhr-minimized-forms-tray';
const activeMinimizedDocks = new Set<symbol>();

/** Returns how many clinical forms are currently minimized in the floating dock tray. */
export const getMinimizedFormCount = (): number => activeMinimizedDocks.size;

/** Whether at least one clinical form is currently minimized on screen. */
export const hasMinimizedForms = (): boolean => activeMinimizedDocks.size > 0;

const getOrCreateMinimizedTray = (): HTMLElement | null => {
  if (typeof document === 'undefined' || !document.body) return null;
  let tray = document.getElementById(MINIMIZED_TRAY_ID);
  if (!tray) {
    tray = document.createElement('div');
    tray.id = MINIMIZED_TRAY_ID;
    tray.className =
      'pointer-events-none fixed bottom-4 right-4 flex flex-col-reverse items-end gap-2 print:hidden';
    tray.style.zIndex = String(LAYER_Z_INDEX.minimizedDock);
    document.body.appendChild(tray);
  }
  return tray;
};

interface MinimizedFormDockProps {
  title: string;
  subtitle?: string;
  dirty?: boolean;
  onRestore: () => void;
  onClose: () => void;
  testId?: string;
}

/**
 * Compact bottom-right floating pill for a minimized clinical form so the clinician
 * can keep working on the census/viewer without losing unsaved edits.
 * Multiple minimized forms stack vertically inside one shared tray without overlapping.
 */
export const MinimizedFormDock: React.FC<MinimizedFormDockProps> = ({
  title,
  subtitle,
  dirty = false,
  onRestore,
  onClose,
  testId = 'minimized-form-dock',
}) => {
  const [tray] = useState<HTMLElement | null>(getOrCreateMinimizedTray);

  useEffect(() => {
    if (!tray) return undefined;
    if (!tray.isConnected && document.body) {
      document.body.appendChild(tray);
    }
    const dockToken = Symbol('minimized-form-dock');
    activeMinimizedDocks.add(dockToken);
    return () => {
      activeMinimizedDocks.delete(dockToken);
      if (activeMinimizedDocks.size === 0) {
        tray.remove();
      }
    };
  }, [tray]);

  if (!tray) return null;

  return createPortal(
    <div
      role="region"
      aria-label={`Formulario minimizado: ${title}`}
      data-testid={testId}
      className="pointer-events-auto flex max-w-[min(360px,calc(100vw-2rem))] items-center gap-1 rounded-full border border-teal-200/90 bg-white/95 p-1 pl-3 shadow-[0_12px_32px_-8px_rgba(15,23,42,0.22)] ring-1 ring-slate-900/5 backdrop-blur-sm"
    >
      <button
        type="button"
        onClick={onRestore}
        aria-label={`Restaurar ${title}`}
        title="Volver al formulario"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-full py-1 pr-1.5 text-left text-xs text-slate-800 transition-colors hover:text-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
      >
        <span className="relative inline-flex shrink-0 text-teal-700">
          <FileText size={14} aria-hidden="true" />
          {dirty && (
            <span
              aria-hidden="true"
              title="Cambios sin guardar"
              className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-amber-500 ring-1 ring-white"
            />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <span className="font-semibold">{title}</span>
          {subtitle ? <span className="ml-1 font-normal text-slate-500">· {subtitle}</span> : null}
        </span>
        <Maximize2 size={13} aria-hidden="true" className="shrink-0 text-slate-400" />
      </button>
      <button
        type="button"
        onClick={onClose}
        aria-label={`Cerrar ${title}`}
        title="Cerrar formulario"
        className={buttonClassName('ghost', 'icon', 'size-7 shrink-0 rounded-full')}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>,
    tray
  );
};
