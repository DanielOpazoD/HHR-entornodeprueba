import React, { useRef } from 'react';
import type { DocumentOption, ActiveTextMark, EditableField } from './types';
import type { CustomMark } from '@/features/census/components/imaging-request/imagingRequestPdfService';
import type { PatientData } from '@/types/domain/patient';
import { DraggableSignatureBox } from '@/components/shared/DraggableSignatureBox';
import type { NormalizedSignatureBox } from '@/utils/signaturePlacementUtils';
import { buildImagingViewerDocumentModel } from './imagingViewerController';
import { FittedOverlayText, type OverlayEditor } from './FittedOverlayText';

interface ImagingViewerProps {
  selectedDoc: DocumentOption;
  zoomed: boolean;
  patient: PatientData;
  requestingPhysician: string;
  editors: Record<EditableField, OverlayEditor>;
  handleCanvasClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
  marks: CustomMark[];
  setMarks: React.Dispatch<React.SetStateAction<CustomMark[]>>;
  activeText: ActiveTextMark | null;
  setActiveText: React.Dispatch<React.SetStateAction<ActiveTextMark | null>>;
  signatureUrl?: string | null;
  stampUrl?: string | null;
  signatureBox?: NormalizedSignatureBox;
  stampBox?: NormalizedSignatureBox;
  onSignatureBoxChange?: (next: NormalizedSignatureBox) => void;
  onStampBoxChange?: (next: NormalizedSignatureBox) => void;
}

export const ImagingViewer: React.FC<ImagingViewerProps> = ({
  selectedDoc,
  zoomed,
  patient,
  requestingPhysician,
  editors,
  handleCanvasClick,
  marks,
  setMarks,
  activeText,
  setActiveText,
  signatureUrl,
  stampUrl,
  signatureBox,
  stampBox,
  onSignatureBoxChange,
  onStampBoxChange,
}) => {
  const viewerModel = buildImagingViewerDocumentModel(selectedDoc, patient, requestingPhysician);
  const canvasRef = useRef<HTMLDivElement>(null);

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain border-slate-200 bg-slate-100 p-3 max-md:border-t md:border-l">
      <div
        data-testid="imaging-sheet"
        ref={canvasRef}
        className={
          'relative mx-auto w-full max-w-[720px] overflow-hidden rounded-sm bg-white shadow-sm ring-1 ring-slate-200 select-none [container-type:inline-size]' +
          (zoomed ? ' max-lg:min-w-[720px]' : '')
        }
        onClick={handleCanvasClick}
        style={{
          aspectRatio: viewerModel.aspectRatio,
          cursor: handleCanvasClick ? 'crosshair' : undefined,
        }}
      >
        <img
          src={viewerModel.imageSrc}
          alt="Base del Formulario"
          className="w-full h-full object-contain pointer-events-none"
          draggable={false}
        />

        {viewerModel.overlays.map(({ field, text, left, top, maxWidth }) => (
          <FittedOverlayText
            key={field}
            text={text}
            width={maxWidth}
            editor={
              field === 'diagnostico' || field === 'medicoTratante' ? editors[field] : undefined
            }
            className="absolute h-[2.1cqw] -translate-y-[78%] font-sans text-[1.7cqw] leading-[2.1cqw]"
            style={{ left, top }}
          />
        ))}

        {/* Active Text Input */}
        {activeText && (
          <input
            aria-label="Texto libre"
            autoFocus
            autoComplete="off"
            type="text"
            value={activeText.text}
            onChange={e => setActiveText(prev => (prev ? { ...prev, text: e.target.value } : null))}
            onBlur={() => {
              if (activeText.text.trim()) {
                setMarks(prev => [
                  ...prev,
                  { x: activeText.x, y: activeText.y, text: activeText.text },
                ]);
              }
              setActiveText(null);
            }}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.currentTarget.blur();
              }
            }}
            // onClick propagation stop to prevent double triggering canvas wrap
            onClick={e => e.stopPropagation()}
            className="absolute font-sans text-sm text-black bg-white/90 border-b border-teal-500 outline-none transform -translate-y-1/2 uppercase px-1 py-0.5 shadow-sm focus:ring-1 focus:ring-teal-500 rounded-sm z-20"
            style={{
              left: `${activeText.x}%`,
              top: `${activeText.y}%`,
              width: 'min(180px,100%)',
            }}
          />
        )}

        {/* Interactive draggable & resizable signature and stamp boxes matching PDF coordinates */}
        {(signatureUrl || stampUrl) && (
          <div data-testid="imaging-signature-preview">
            {signatureUrl && signatureBox && onSignatureBoxChange && (
              <DraggableSignatureBox
                kind="signature"
                imageUrl={signatureUrl}
                alt="Vista previa de firma"
                label="Firma"
                box={signatureBox}
                containerRef={canvasRef}
                onChange={onSignatureBoxChange}
                testId="imaging-signature-box"
              />
            )}
            {stampUrl && stampBox && onStampBoxChange && (
              <DraggableSignatureBox
                kind="stamp"
                imageUrl={stampUrl}
                alt="Vista previa de timbre"
                label="Timbre"
                box={stampBox}
                containerRef={canvasRef}
                onChange={onStampBoxChange}
                testId="imaging-stamp-box"
              />
            )}
          </div>
        )}

        {/* Marks */}
        {marks.map((mark, i) => (
          <div
            key={i}
            className={`absolute pointer-events-none transform -translate-y-1/2 z-10 ${mark.text ? 'font-sans text-[1.7cqw] text-black uppercase whitespace-nowrap' : '-translate-x-1/2 font-bold text-blue-700 flex items-center justify-center'}`}
            style={{
              left: `${mark.x}%`,
              top: `${mark.y}%`,
              fontSize: mark.text ? undefined : '2.4cqw',
              lineHeight: 1,
            }}
          >
            {mark.text ? mark.text.toUpperCase() : 'X'}
          </div>
        ))}
      </div>
    </div>
  );
};
