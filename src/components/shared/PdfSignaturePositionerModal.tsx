import { useEffect, useRef, useState } from 'react';
import { Move, RotateCcw } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { DraggableSignatureBox } from '@/components/shared/DraggableSignatureBox';
import { loadPdfJsTextRuntime } from '@/services/pdf/pdfJsTextRuntime';
import {
  buildDefaultNormalizedPlacement,
  type NormalizedSignaturePlacement,
  type PdfBottomLeftBox,
} from '@/utils/signaturePlacementUtils';

export interface PdfSignaturePositionTarget {
  templateUrl: string;
  pageIndex: number;
  pageWidth: number;
  pageHeight: number;
  defaultRect: PdfBottomLeftBox;
  defaultStampRect?: PdfBottomLeftBox;
  documentTitle: string;
}

interface PdfSignaturePositionerModalProps {
  target: PdfSignaturePositionTarget;
  signatureUrl: string | null;
  stampUrl: string | null;
  initialPlacement: NormalizedSignaturePlacement | null;
  onApply: (placement: NormalizedSignaturePlacement | null) => void;
  onClose: () => void;
}

/**
 * Interactive visual PDF page overlay modal for moving and resizing Firma and Timbre
 * with the mouse on any autocompletable PDF template (Biblioteca Clínica forms & MEDIF).
 */
export default function PdfSignaturePositionerModal({
  target,
  signatureUrl,
  stampUrl,
  initialPlacement,
  onApply,
  onClose,
}: PdfSignaturePositionerModalProps) {
  const defaults = buildDefaultNormalizedPlacement(
    target.defaultRect,
    target.pageWidth,
    target.pageHeight,
    {
      stampRect: target.defaultStampRect,
      hasSignature: Boolean(signatureUrl),
      hasStamp: Boolean(stampUrl),
    }
  );

  const [draft, setDraft] = useState<{
    signature: NormalizedSignaturePlacement['signature'];
    stamp: NormalizedSignaturePlacement['stamp'];
  }>({
    signature: initialPlacement?.signature ?? defaults.signature,
    stamp: initialPlacement?.stamp ?? defaults.stamp,
  });
  const [renderState, setRenderState] = useState<'loading' | 'ready' | 'error'>('loading');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    const renderPdfPage = async () => {
      setRenderState('loading');
      try {
        const [pdfjs, response] = await Promise.all([
          loadPdfJsTextRuntime(),
          fetch(target.templateUrl),
        ]);
        if (!response.ok) throw new Error('No se pudo cargar la plantilla PDF.');
        const bytes = new Uint8Array(await response.arrayBuffer());
        const doc = await pdfjs.getDocument({ data: bytes }).promise;
        const page = await doc.getPage(target.pageIndex + 1);
        if (cancelled) {
          await doc.destroy();
          return;
        }
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = canvasRef.current;
        if (!canvas) {
          await doc.destroy();
          return;
        }
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const context = canvas.getContext('2d');
        if (!context) {
          await doc.destroy();
          return;
        }
        await page.render({ canvasContext: context, viewport, canvas }).promise;
        await doc.destroy();
        if (!cancelled) setRenderState('ready');
      } catch {
        if (!cancelled) setRenderState('error');
      }
    };
    void renderPdfPage();
    return () => {
      cancelled = true;
    };
  }, [target.pageIndex, target.templateUrl]);

  const handleReset = () => {
    setDraft({ signature: defaults.signature, stamp: defaults.stamp });
  };

  return (
    <BaseModal
      isOpen={true}
      onClose={onClose}
      title={`Posición y tamaño · ${target.documentTitle}`}
      icon={<Move size={17} />}
      size="3xl"
      backdropZIndex={80}
      variant="white"
      closeOnBackdrop={false}
      dataTestId="pdf-signature-positioner-modal"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50/70 px-3.5 py-2 text-xs text-indigo-900">
          <span>
            Arrastra la <strong>firma</strong> o el <strong>timbre</strong> con el mouse para
            moverlos y usa los círculos en las esquinas para cambiar su tamaño.
          </span>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-50"
          >
            <RotateCcw size={12} />
            Restablecer posición
          </button>
        </div>

        <div className="max-h-[68vh] overflow-y-auto rounded-xl border border-slate-200 bg-slate-200/70 p-4">
          <div
            ref={stageRef}
            className="relative mx-auto w-full max-w-[660px] overflow-hidden rounded-sm bg-white shadow-lg"
            style={{ aspectRatio: `${target.pageWidth} / ${target.pageHeight}` }}
          >
            <canvas ref={canvasRef} className="block h-full w-full" />

            {renderState === 'loading' && (
              <div className="absolute inset-0 flex items-center justify-center bg-white/80 text-xs font-medium text-slate-500">
                Preparando vista del documento…
              </div>
            )}

            {renderState === 'error' && (
              <div className="absolute inset-0 flex items-center justify-center bg-slate-50/90 p-4 text-center text-xs text-slate-600">
                No se pudo previsualizar la plantilla de fondo, pero aún puedes ajustar la posición
                relativa dentro de la página.
              </div>
            )}

            {signatureUrl && draft.signature && (
              <DraggableSignatureBox
                kind="signature"
                imageUrl={signatureUrl}
                alt="Posición de la firma"
                label="Firma"
                box={draft.signature}
                containerRef={stageRef}
                onChange={next => setDraft(prev => ({ ...prev, signature: next }))}
                testId="pdf-positioner-signature-box"
              />
            )}

            {stampUrl && draft.stamp && (
              <DraggableSignatureBox
                kind="stamp"
                imageUrl={stampUrl}
                alt="Posición del timbre"
                label="Timbre"
                box={draft.stamp}
                containerRef={stageRef}
                onChange={next => setDraft(prev => ({ ...prev, stamp: next }))}
                testId="pdf-positioner-stamp-box"
              />
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3.5 py-2 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => {
              onApply({
                signature: signatureUrl ? draft.signature : undefined,
                stamp: stampUrl ? draft.stamp : undefined,
              });
              onClose();
            }}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700"
          >
            Aplicar posición
          </button>
        </div>
      </div>
    </BaseModal>
  );
}
