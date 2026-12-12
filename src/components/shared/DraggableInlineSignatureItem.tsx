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
  /** Optional independent origin (% from left) inside a CSS size container. */
  anchorX?: number;
  bounds?: {
    minX?: number;
    maxX?: number;
    minY?: number;
    maxY?: number;
    minHeight?: number;
    maxHeight?: number;
  };
}

const BASELINE_INSET = 12;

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
  anchorX,
  bounds,
}) => {
  const [active, setActive] = useState(false);
  const groupRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<InlineDragSession | null>(null);

  // A drag past an edge or a narrower screen can clamp the image. Resume where it is visible.
  const visibleTransform = () => {
    const item = groupRef.current;
    if (anchorX === undefined || !item?.parentElement) return transform;
    const frame = item.parentElement.getBoundingClientRect();
    const image = item.getBoundingClientRect();
    return {
      ...transform,
      x: Math.round(image.left - frame.left - (anchorX * frame.width) / 100),
      y: Math.round(image.bottom - frame.top - item.parentElement.clientHeight) + BASELINE_INSET,
    };
  };

  const begin = (event: React.PointerEvent<HTMLElement>, mode: 'move' | 'resize') => {
    event.stopPropagation();
    event.preventDefault();
    groupRef.current?.focus({ preventScroll: true });
    sessionRef.current = {
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startTransform: visibleTransform(),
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

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 12 : 4;
    const current = { ...visibleTransform() };
    switch (event.key) {
      case 'ArrowLeft':
        current.x -= step;
        break;
      case 'ArrowRight':
        current.x += step;
        break;
      case 'ArrowUp':
        current.y -= step;
        break;
      case 'ArrowDown':
        current.y += step;
        break;
      case '+':
      case '=':
        current.height += step;
        break;
      case '-':
        current.height -= step;
        break;
      default:
        return;
    }
    event.preventDefault();
    onChange(clampInlineSignatureTransform(current, bounds));
  };

  const badgeBg = kind === 'stamp' ? 'bg-sky-600' : 'bg-emerald-600';
  const handleBorder = kind === 'stamp' ? 'border-sky-600' : 'border-emerald-600';
  const revealClass = active
    ? 'opacity-100'
    : 'opacity-0 group-hover/inline-sig:opacity-100 group-focus/inline-sig:opacity-100 [@media(pointer:coarse)]:opacity-100';

  return (
    <div
      ref={groupRef}
      role="group"
      tabIndex={0}
      aria-label={`${label}: arrastra o usa las flechas para mover y + / - para cambiar tamaño`}
      onPointerDown={event => begin(event, 'move')}
      onPointerMove={handleMove}
      onPointerUp={finish}
      onPointerCancel={finish}
      onKeyDown={handleKeyDown}
      style={{
        transform:
          anchorX === undefined
            ? `translate(${transform.x}px, ${transform.y}px)`
            : `translate(clamp(0px, ${anchorX}cqw + ${transform.x}px, 100cqw - 100%), clamp(100% - 100cqh, ${transform.y - BASELINE_INSET}px, 0px))`,
        height: `${transform.height}px`,
        touchAction: 'none',
      }}
      className={`group/inline-sig ${anchorX === undefined ? 'relative' : 'absolute bottom-0 left-0'} inline-flex shrink-0 select-none items-end focus:outline-none focus:ring-2 focus:ring-sky-500/50 ${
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
        } ${revealClass}`}
      />
      <span
        className={`clinical-document-print-control pointer-events-none absolute -top-4 left-0 rounded px-1 py-0.5 text-[8px] font-bold uppercase tracking-wider text-white shadow-sm transition-opacity print:hidden ${badgeBg} ${revealClass}`}
      >
        {label}
      </span>
      <span
        aria-label={`Cambiar tamaño de ${label}`}
        onPointerDown={event => begin(event, 'resize')}
        onPointerMove={handleMove}
        onPointerUp={finish}
        onPointerCancel={finish}
        className={`clinical-document-print-control absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 cursor-nwse-resize rounded-full border-2 bg-white shadow transition-opacity after:absolute after:-inset-2 after:content-[''] print:hidden ${handleBorder} ${revealClass}`}
      />
    </div>
  );
};
