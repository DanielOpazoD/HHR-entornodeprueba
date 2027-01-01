import React, { useRef, useState } from 'react';
import { Printer } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';

interface NursingSheetPreviewProps {
  html: string;
  title: string;
  overflowHint?: string;
  onPreviewReady?: (sheet: HTMLElement) => void;
  children?: React.ReactNode;
}

/** Print only the reviewed page. A new patient or shift invalidates the previous frame. */
export const NursingSheetPreview: React.FC<NursingSheetPreviewProps> = ({
  html,
  title,
  overflowHint,
  onPreviewReady,
  children,
}) => {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState('');
  const [overflow, setOverflow] = useState(false);
  const onLoad = (event: React.SyntheticEvent<HTMLIFrameElement>) => {
    const target = event.currentTarget.contentWindow;
    const sheet = target?.document.querySelector<HTMLElement>('.sheet');
    if (!target || !sheet) return;
    // In the preview the paper's min-height is the full sheet, including print margins.
    const height = Number.parseFloat(target.getComputedStyle(sheet).minHeight);
    setOverflow(Boolean(overflowHint && sheet.offsetHeight > height + 1));
    onPreviewReady?.(sheet);
    setLoaded(html);
  };
  const [failed, setFailed] = useState(false);
  const print = () => {
    const target = frame.current?.contentWindow;
    if (!target || overflow || loaded !== html) return;
    try {
      target.focus();
      target.print();
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        {children}
        <button
          type="button"
          disabled={overflow || loaded !== html}
          onClick={print}
          className={buttonClassName('primary', 'sm', 'ml-auto')}
        >
          <Printer size={15} aria-hidden="true" /> Imprimir
        </button>
      </div>
      {overflow && (
        <p role="alert" className="text-xs text-amber-800">
          {overflowHint}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-xs text-amber-800">
          No se pudo imprimir la planilla. Vuelve a intentarlo.
        </p>
      )}
      <iframe
        key={html}
        ref={frame}
        title={title}
        sandbox="allow-same-origin allow-modals"
        className="h-[62dvh] w-full rounded-lg border border-slate-200 bg-slate-100"
        srcDoc={html}
        onLoad={onLoad}
      />
    </div>
  );
};
