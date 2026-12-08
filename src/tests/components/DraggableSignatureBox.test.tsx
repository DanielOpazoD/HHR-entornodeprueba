// @vitest-environment jsdom
import React, { useRef, useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DraggableSignatureBox } from '@/components/shared/DraggableSignatureBox';
import { DraggableInlineSignatureItem } from '@/components/shared/DraggableInlineSignatureItem';
import type {
  InlineSignatureTransform,
  NormalizedSignatureBox,
} from '@/utils/signaturePlacementUtils';

const CanvasHarness: React.FC<{ onCanvasClick?: () => void }> = ({ onCanvasClick }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<NormalizedSignatureBox>({ x: 40, y: 50, width: 20, height: 10 });

  return (
    <div
      ref={containerRef}
      data-testid="stage"
      onClick={onCanvasClick}
      style={{ width: 500, height: 500 }}
    >
      <DraggableSignatureBox
        kind="signature"
        imageUrl="blob:sig"
        alt="Firma arrastrable"
        label="Firma"
        box={box}
        containerRef={containerRef}
        onChange={setBox}
        testId="drag-box"
      />
    </div>
  );
};

const InlineHarness: React.FC = () => {
  const [transform, setTransform] = useState<InlineSignatureTransform>({ x: 0, y: 0, height: 32 });
  return (
    <DraggableInlineSignatureItem
      kind="stamp"
      imageUrl="blob:stamp"
      alt="Timbre inline"
      label="Timbre"
      transform={transform}
      onChange={setTransform}
    />
  );
};

describe('DraggableSignatureBox & DraggableInlineSignatureItem', () => {
  afterEach(() => {
    cleanup();
  });

  it('moves and resizes DraggableSignatureBox via pointer drag without triggering parent canvas click', () => {
    const onCanvasClick = vi.fn();
    render(<CanvasHarness onCanvasClick={onCanvasClick} />);
    const stage = screen.getByTestId('stage');
    stage.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 500,
        height: 500,
        right: 500,
        bottom: 500,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;

    const box = screen.getByTestId('drag-box');
    // Drag box +50px right (+10%) and -25px up (-5%)
    fireEvent.pointerDown(box, { pointerId: 1, clientX: 200, clientY: 250 });
    fireEvent.pointerMove(box, { pointerId: 1, clientX: 250, clientY: 225 });
    fireEvent.pointerUp(box, { pointerId: 1, clientX: 250, clientY: 225 });
    fireEvent.click(box);

    expect(box).toHaveStyle({ left: '50%', top: '45%' });
    expect(onCanvasClick).not.toHaveBeenCalled();

    // Resize via bottom-right corner handle (+50px right = +10% width, +25px down = +5% height)
    const seHandle = screen.getByLabelText(/esquina inferior derecha/i);
    fireEvent.pointerDown(seHandle, { pointerId: 2, clientX: 350, clientY: 275 });
    fireEvent.pointerMove(seHandle, { pointerId: 2, clientX: 400, clientY: 300 });
    fireEvent.pointerUp(seHandle, { pointerId: 2, clientX: 400, clientY: 300 });

    expect(box).toHaveStyle({ width: '30%', height: '15%' });
  });

  it('moves and resizes DraggableInlineSignatureItem smoothly with mouse drag', () => {
    render(<InlineHarness />);
    const group = screen.getByRole('group', { name: /Timbre/i });

    fireEvent.pointerDown(group, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(group, { pointerId: 1, clientX: 140, clientY: 85 });
    fireEvent.pointerUp(group, { pointerId: 1, clientX: 140, clientY: 85 });
    expect(group).toHaveStyle({ transform: 'translate(40px, -15px)' });

    const resizeHandle = screen.getByLabelText('Cambiar tamaño de Timbre');
    fireEvent.pointerDown(resizeHandle, { pointerId: 2, clientX: 140, clientY: 120 });
    fireEvent.pointerMove(resizeHandle, { pointerId: 2, clientX: 140, clientY: 144 });
    fireEvent.pointerUp(resizeHandle, { pointerId: 2, clientX: 140, clientY: 144 });
    expect(group).toHaveStyle({ height: '56px' });
  });

  it('supports keyboard move/resize on DraggableInlineSignatureItem and focuses DraggableSignatureBox on tap', () => {
    render(<InlineHarness />);
    const group = screen.getByRole('group', { name: /Timbre/i });
    expect(group).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(group, { key: 'ArrowRight' });
    fireEvent.keyDown(group, { key: 'ArrowUp', shiftKey: true });
    fireEvent.keyDown(group, { key: '+' });
    expect(group).toHaveStyle({ transform: 'translate(4px, -12px)', height: '36px' });

    cleanup();
    render(<CanvasHarness />);
    const box = screen.getByTestId('drag-box');
    const stage = screen.getByTestId('stage');
    stage.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 500,
        height: 500,
        right: 500,
        bottom: 500,
        x: 0,
        y: 0,
        toJSON: () => {},
      }) as DOMRect;
    fireEvent.pointerDown(box, { pointerId: 3, clientX: 100, clientY: 100 });
    expect(document.activeElement).toBe(box);
  });
});
