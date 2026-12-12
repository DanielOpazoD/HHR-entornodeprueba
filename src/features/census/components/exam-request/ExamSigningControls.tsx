import { RotateCcw, Settings } from 'lucide-react';
import type { DocumentSignatureSelection } from '@/hooks/useDocumentSignatureSelection';
import type { InlineSignatureTransform } from '@/utils/signaturePlacementUtils';

export type ExamPlacement = Record<'signature' | 'stamp', InlineSignatureTransform>;
export const INITIAL_PLACEMENT: ExamPlacement = {
  signature: { x: 0, y: 0, height: 36 },
  stamp: { x: 0, y: 0, height: 44 },
};

interface ExamSigningControlsProps {
  signing: DocumentSignatureSelection;
  placement: ExamPlacement;
  onReset: (kind: keyof ExamPlacement) => void;
  onConfigure: () => void;
}

export const ExamSigningControls = ({
  signing,
  placement,
  onReset,
  onConfigure,
}: ExamSigningControlsProps) => (
  <div className="flex items-center gap-1 sm:gap-2 text-xs font-medium text-slate-700 print:hidden">
    {[signing.signature, signing.stamp].map(asset => {
      const kind = asset.kind;
      const label = kind === 'signature' ? 'Firma' : 'Timbre';
      const current = placement[kind];
      const changed = current.x || current.y || current.height !== INITIAL_PLACEMENT[kind].height;
      const missing = asset.saved.status === 'none' && !asset.localUrl;
      return (
        <div key={kind} className="inline-flex items-center">
          <label
            className="inline-flex items-center gap-1.5"
            title={missing ? 'Sin guardar' : undefined}
          >
            <input
              type="checkbox"
              checked={asset.include && !missing}
              disabled={missing}
              onChange={event => asset.setInclude(event.target.checked)}
              className="size-3.5 accent-teal-700"
            />
            {label}
          </label>
          {changed && (
            <button
              type="button"
              onClick={() => onReset(kind)}
              title={`Restablecer ${label.toLowerCase()}`}
              className="inline-flex size-6 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-teal-700"
            >
              <RotateCcw size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      );
    })}
    <button
      type="button"
      onClick={onConfigure}
      title="Configurar firma y timbre"
      aria-label="Configurar firma y timbre"
      className="ml-auto inline-flex min-h-6 items-center gap-1 rounded px-1 text-[11px] text-slate-600 hover:bg-slate-100 hover:text-teal-700"
    >
      <Settings size={14} aria-hidden="true" /> <span className="hidden sm:inline">Configurar</span>
    </button>
  </div>
);
