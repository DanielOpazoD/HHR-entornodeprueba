import React, { useRef, useState } from 'react';
import {
  clampInlineSignatureTransform,
  type InlineSignatureTransform,
} from '@/utils/signaturePlacementUtils';

interface DraggableInlineSignatureItemProps {
  kind: 'signature' | 'stamp';
  imageUrl: string;
  alt: string;
  label: string;
  transform: InlineSignatureTransform;
  onChange: (next: InlineSignatureTransform) => void;
  bounds?: {
    minX?: number;
    maxX?: number;
    minY?: number;
    maxY?: number;
    minHeight?: number;
    maxHeight?: number;
  };
}

interface InlineDragSession {
  mode: 'move' | 'resize';
  startClientX: number;
  startClientY: number;
  startTransform: InlineSignatureTransform;
}

/**
 * Draggable & resizable inline signature/stamp image for DOM-printed sheets (Lab & Epicrisis).
 * All interactive handles carry both `print:hidden` and `clinical-document-print-control` so
 * printed documents render only clean ink at the exact position and size selected by the clinician.
 */
export const DraggableInlineSignatureItem: React.FC<DraggableInlineSignatureItemProps> = ({
  kind,
  imageUrl,
  alt,
  label,
  transform,
  onChange,
  bounds,
}) => {
  const [active, setActive] = useState(false);
  const sessionRef = useRef<InlineDragSession | null>(null);

  const begin = (event: React.PointerEvent<HTMLElement>, mode: 'move' | 'resize') => {
    event.stopPropagation();
    event.preventDefault();
    sessionRef.current = {
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startTransform: transform,
    };
    setActive(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleMove = (event: React.PointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session) return;
    event.stopPropagation();
    const dx = event.clientX - session.startClientX;
    const dy = event.clientY - session.startClientY;
    if (session.mode === 'move') {
      onChange(
        clampInlineSignatureTransform(
          {
            ...session.startTransform,
            x: session.startTransform.x + dx,
            y: session.startTransform.y + dy,
          },
          bounds
        )
      );
    } else {
      // Combine vertical and horizontal drag smoothly so dragging bottom-right scales intuitively.
      const deltaSize = Math.abs(dx) > Math.abs(dy) ? dx * 0.55 : dy;
      onChange(
        clampInlineSignatureTransform(
          {
            ...session.startTransform,
            height: session.startTransform.height + deltaSize,
          },
          bounds
        )
      );
    }
  };

  const finish = (event: React.PointerEvent<HTMLElement>) => {
    if (!sessionRef.current) return;
    event.stopPropagation();
    sessionRef.current = null;
    setActive(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const badgeBg = kind === 'stamp' ? 'bg-sky-600' : 'bg-emerald-600';
  const handleBorder = kind === 'stamp' ? 'border-sky-600' : 'border-emerald-600';

  return (
    <div
      role="group"
      aria-label={`${label}: arrastra para mover o usa la esquina para cambiar tamaño`}
      onPointerDown={event => begin(event, 'move')}
      onPointerMove={handleMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      style={{
        transform: `translate(${transform.x}px, ${transform.y}px)`,
        height: `${transform.height}px`,
        touchAction: 'none',
      }}
      className={`group/inline-sig relative inline-flex shrink-0 select-none items-end ${
        active ? 'z-30 cursor-grabbing' : 'z-10 cursor-grab'
      }`}
    >
      <img
        src={imageUrl}
        alt={alt}
        style={{ height: `${transform.height}px` }}
        className="pointer-events-none w-auto max-w-[240px] object-contain object-left-bottom"
        draggable={false}
      />
      <span
        className={`clinical-document-print-control pointer-events-none absolute -inset-0.5 rounded border border-dashed transition-opacity print:hidden ${
          kind === 'stamp' ? 'border-sky-500/80' : 'border-emerald-500/80'
        } ${active ? 'opacity-100' : 'opacity-0 group-hover/inline-sig:opacity-100'}`}
      />
      <span
        className={`clinical-document-print-control pointer-events-none absolute -top-4 left-0 rounded px-1 py-0.5 text-[8px] font-bold uppercase tracking-wider text-white shadow-sm transition-opacity print:hidden ${badgeBg} ${
          active ? 'opacity-100' : 'opacity-0 group-hover/inline-sig:opacity-100'
        }`}
      >
        {label}
      </span>
      <span
        role="slider"
        aria-label={`Cambiar tamaño de ${label}`}
        aria-valuenow={transform.height}
        onPointerDown={event => begin(event, 'resize')}
        onPointerMove={handleMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        className={`clinical-document-print-control absolute -bottom-1.5 -right-1.5 h-3 w-3 cursor-nwse-resize rounded-full border-2 bg-white shadow transition-opacity print:hidden ${handleBorder} ${
          active ? 'opacity-100' : 'opacity-0 group-hover/inline-sig:opacity-100'
        }`}
      />
    </div>
  );
};
