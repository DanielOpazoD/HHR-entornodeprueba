import React, { useLayoutEffect, useRef, useState } from 'react';
import { fitFontSizePx } from './imagingViewerController';

export interface OverlayEditor {
  ref: React.RefObject<HTMLInputElement | null>;
  label: string;
  onChange: (value: string) => void;
}

interface FittedOverlayTextProps {
  editor?: OverlayEditor;
  text: string;
  className: string;
  style: React.CSSProperties;
  width: string;
}

/** One line inside its field: the font shrinks instead of wrapping, clipping or overlapping. */
export const FittedOverlayText: React.FC<FittedOverlayTextProps> = ({
  text,
  className,
  style,
  width,
  editor,
}) => {
  const ref = useRef<HTMLDivElement>(null);

  const { ref: inputRef, label, onChange } = editor ?? {};
  const fieldRef = inputRef ?? ref;
  const [editing, setEditing] = useState(false);
  useLayoutEffect(() => {
    const element = fieldRef.current;
    if (!element) return undefined;

    const fit = () => {
      element.style.fontSize = '';
      if (editing) return;
      const baseSize = Number.parseFloat(window.getComputedStyle(element).fontSize);
      if (!Number.isFinite(baseSize)) return;
      const size = fitFontSizePx(baseSize, element.clientWidth, element.scrollWidth);
      if (size < baseSize) element.style.fontSize = `${size}px`;
    };

    fit();
    // The paper can resize when the viewport or zoom changes.
    if (typeof ResizeObserver === 'undefined' || !element.parentElement) return undefined;
    const observer = new ResizeObserver(fit);
    observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, [text, fieldRef, editing]);

  if (onChange)
    return (
      <input
        ref={inputRef}
        type="text"
        aria-label={label}
        placeholder={label}
        autoComplete="off"
        value={text}
        title={text || label}
        onChange={event => onChange(event.target.value)}
        onClick={event => event.stopPropagation()}
        onFocus={() => setEditing(true)}
        onBlur={event => {
          event.currentTarget.scrollLeft = 0;
          setEditing(false);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
        className={
          className +
          ' cursor-text select-text rounded-sm border-0 border-b border-teal-500/70 bg-teal-50/80 p-0 text-teal-950 placeholder:text-teal-700 hover:bg-teal-100/70 focus:z-20 focus:bg-white focus:outline-2 focus:outline-teal-600'
        }
        style={{ ...style, width }}
      />
    );

  return (
    <div
      ref={ref}
      className={className + ' pointer-events-none whitespace-nowrap'}
      style={{ ...style, width }}
    >
      {text}
    </div>
  );
};
