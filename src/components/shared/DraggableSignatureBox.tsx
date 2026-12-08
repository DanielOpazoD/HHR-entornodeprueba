import React, { useRef, useState } from 'react';
import {
  moveNormalizedBox,
  resizeNormalizedBox,
  type NormalizedSignatureBox,
  type SignatureResizeHandle,
} from '@/utils/signaturePlacementUtils';

interface DraggableSignatureBoxProps {
  kind: 'signature' | 'stamp';
  imageUrl: string;
  alt: string;
  label: string;
  box: NormalizedSignatureBox;
  containerRef: React.RefObject<HTMLElement | null>;
  onChange: (next: NormalizedSignatureBox) => void;
  testId?: string;
}

const HANDLES: ReadonlyArray<{
  id: SignatureResizeHandle;
  className: string;
  ariaLabel: string;
}> = [
  {
    id: 'nw',
    className: '-left-1.5 -top-1.5 cursor-nwse-resize',
    ariaLabel: 'Redimensionar esquina superior izquierda',
  },
  {
    id: 'ne',
    className: '-right-1.5 -top-1.5 cursor-nesw-resize',
    ariaLabel: 'Redimensionar esquina superior derecha',
  },
  {
    id: 'sw',
    className: '-bottom-1.5 -left-1.5 cursor-nesw-resize',
    ariaLabel: 'Redimensionar esquina inferior izquierda',
  },
  {
    id: 'se',
    className: '-bottom-1.5 -right-1.5 cursor-nwse-resize',
    ariaLabel: 'Redimensionar esquina inferior derecha',
  },
];

interface DragSession {
  mode: 'move' | SignatureResizeHandle;
  startClientX: number;
  startClientY: number;
  startBox: NormalizedSignatureBox;
  containerWidth: number;
  containerHeight: number;
}

/**
 * Interactive draggable & 4-corner resizable signature/stamp overlay over a page canvas.
 * Stops pointer & click propagation so parent canvas click-to-mark tools never misfire.
 */
export const DraggableSignatureBox: React.FC<DraggableSignatureBoxProps> = ({
  kind,
  imageUrl,
  alt,
  label,
  box,
  containerRef,
  onChange,
  testId,
}) => {
  const [active, setActive] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<DragSession | null>(null);

  const startSession = (
    event: React.PointerEvent<HTMLElement>,
    mode: 'move' | SignatureResizeHandle
  ) => {
    event.stopPropagation();
    event.preventDefault();
    boxRef.current?.focus({ preventScroll: true });
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    sessionRef.current = {
      mode,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startBox: box,
      containerWidth: rect.width,
      containerHeight: rect.height,
    };
    setActive(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session) return;
    event.stopPropagation();
    const deltaXPct = ((event.clientX - session.startClientX) / session.containerWidth) * 100;
    const deltaYPct = ((event.clientY - session.startClientY) / session.containerHeight) * 100;
    const next =
      session.mode === 'move'
        ? moveNormalizedBox(session.startBox, deltaXPct, deltaYPct)
        : resizeNormalizedBox(session.startBox, session.mode, deltaXPct, deltaYPct);
    onChange(next);
  };

  const endSession = (event: React.PointerEvent<HTMLElement>) => {
    if (!sessionRef.current) return;
    event.stopPropagation();
    sessionRef.current = null;
    setActive(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 2 : 0.6;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onChange(moveNormalizedBox(box, -step, 0));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onChange(moveNormalizedBox(box, step, 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      onChange(moveNormalizedBox(box, 0, -step));
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      onChange(moveNormalizedBox(box, 0, step));
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      onChange(resizeNormalizedBox(box, 'se', step, step));
    } else if (event.key === '-') {
      event.preventDefault();
      onChange(resizeNormalizedBox(box, 'se', -step, -step));
    }
  };

  const accentBorder =
    kind === 'stamp'
      ? active
        ? 'border-sky-600 bg-sky-50/20 shadow-sm'
        : 'border-sky-400/70 hover:border-sky-500 hover:bg-sky-50/15'
      : active
        ? 'border-indigo-600 bg-indigo-50/20 shadow-sm'
        : 'border-indigo-400/70 hover:border-indigo-500 hover:bg-indigo-50/15';

  const badgeBg = kind === 'stamp' ? 'bg-sky-600' : 'bg-indigo-600';
  const handleBorder = kind === 'stamp' ? 'border-sky-600' : 'border-indigo-600';
  const revealClass = active
    ? 'opacity-100'
    : 'opacity-0 group-hover/sig:opacity-100 group-focus/sig:opacity-100 [@media(pointer:coarse)]:opacity-100';

  return (
    <div
      ref={boxRef}
      role="group"
      tabIndex={0}
      aria-label={`${label}: arrastra para mover o usa las esquinas para cambiar el tamaño`}
      data-testid={testId}
      onClick={event => event.stopPropagation()}
      onPointerDown={event => startSession(event, 'move')}
      onPointerMove={handlePointerMove}
      onPointerUp={endSession}
      onPointerCancel={endSession}
      onKeyDown={handleKeyDown}
      style={{
        left: `${box.x}%`,
        top: `${box.y}%`,
        width: `${box.width}%`,
        height: `${box.height}%`,
        touchAction: 'none',
      }}
      className={`group/sig absolute z-20 flex select-none items-center justify-center rounded border border-dashed transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500/60 ${
        active ? 'cursor-grabbing' : 'cursor-grab'
      } ${accentBorder}`}
    >
      <img
        src={imageUrl}
        alt={alt}
        draggable={false}
        className="pointer-events-none max-h-full max-w-full object-contain"
      />

      <span
        className={`pointer-events-none absolute -top-5 left-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white shadow-sm transition-opacity ${badgeBg} ${revealClass}`}
      >
        {label}
      </span>

      {HANDLES.map(handle => (
        <span
          key={handle.id}
          aria-label={`${handle.ariaLabel} (${label})`}
          onClick={event => event.stopPropagation()}
          onPointerDown={event => startSession(event, handle.id)}
          onPointerMove={handlePointerMove}
          onPointerUp={endSession}
          onPointerCancel={endSession}
          className={`absolute h-3.5 w-3.5 rounded-full border-2 bg-white shadow transition-opacity after:absolute after:-inset-2 after:content-[''] ${handleBorder} ${handle.className} ${revealClass}`}
        />
      ))}
    </div>
  );
};
