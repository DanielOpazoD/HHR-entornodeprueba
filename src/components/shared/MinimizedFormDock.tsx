import React from 'react';
import { createPortal } from 'react-dom';
import { FileText, Maximize2, X } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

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
 */
export const MinimizedFormDock: React.FC<MinimizedFormDockProps> = ({
  title,
  subtitle,
  dirty = false,
  onRestore,
  onClose,
  testId = 'minimized-form-dock',
}) =>
  createPortal(
    <div
      role="region"
      aria-label={`Formulario minimizado: ${title}`}
      data-testid={testId}
      style={{ zIndex: LAYER_Z_INDEX.drawer }}
      className="fixed bottom-4 right-4 flex max-w-[min(360px,calc(100vw-2rem))] items-center gap-1 rounded-full border border-teal-200/90 bg-white/95 p-1 pl-3 shadow-[0_12px_32px_-8px_rgba(15,23,42,0.22)] ring-1 ring-slate-900/5 backdrop-blur-sm print:hidden"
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
    document.body
  );
