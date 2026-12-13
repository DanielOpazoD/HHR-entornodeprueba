import React, { useCallback, useState, useEffect, useLayoutEffect, useRef } from 'react';

interface DebouncedTextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  value: string;
  onChangeValue: (value: string) => void;
  renderPrint?: (text: string) => React.ReactNode;
  debounceMs?: number;
  minRows?: number;
}

/**
 * Textarea component that maintains local state while typing
 * and flushes drafts on blur, tab hide or unmount.
 * Features auto-resizing height based on content.
 */
export const DebouncedTextarea: React.FC<DebouncedTextareaProps> = ({
  value,
  onChangeValue,
  renderPrint,
  className = '',
  debounceMs = 1000,
  minRows = 2,
  ...props
}) => {
  const [localValue, setLocalValue] = useState(value);
  const [isFocused, setIsFocused] = useState(false);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const localValueRef = useRef(localValue);
  const propValueRef = useRef(value);
  const onChangeValueRef = useRef(onChangeValue);
  useLayoutEffect(() => {
    localValueRef.current = localValue;
    propValueRef.current = value;
    onChangeValueRef.current = onChangeValue;
    // An acknowledged edit must not overwrite a subsequent remote note.
    if (localValue === value && debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, [localValue, value, onChangeValue]);

  // Keep the caret stable during remote updates and track accepted drafts.
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue && (!isFocused || localValue === value)) {
    setLocalValue(value);
    setPrevValue(value);
  }

  // Native field sizing also reflows on width changes. Older browsers keep a scrollable fallback.
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!field || window.CSS?.supports?.('field-sizing', 'content')) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
  }, [localValue, minRows]);

  // The timer is also the dirty flag. Clear it before notifying the parent so that
  // hiding and unmounting in succession cannot submit a note twice.
  const flush = useCallback(() => {
    if (debounceTimerRef.current === null) return;
    clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = null;
    if (localValueRef.current !== propValueRef.current) {
      onChangeValueRef.current(localValueRef.current);
    }
  }, []);

  useEffect(() => flush, [flush]);
  useEffect(() => {
    if (!isFocused) return;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
    };
  }, [flush, isFocused]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    localValueRef.current = e.target.value;
    setLocalValue(e.target.value);
    if (debounceTimerRef.current !== null) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(flush, debounceMs);
  };

  const handleBlur = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    setIsFocused(false);
    if (debounceTimerRef.current !== null) {
      flush();
    } else if (localValue !== value) {
      localValueRef.current = value;
      setLocalValue(value);
      setPrevValue(value);
    }
    props.onBlur?.(e);
  };

  const handleFocus = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    setIsFocused(true);
    if (props.onFocus) props.onFocus(e);
  };

  return (
    <>
      <textarea
        {...props}
        ref={textareaRef}
        className={`field-sizing-content resize-none print:hidden ${className}`}
        value={localValue}
        onChange={handleChange}
        onBlur={handleBlur}
        onFocus={handleFocus}
        rows={minRows}
      />
      {/* Print what was typed without waiting for persistence. Untouched fields use remote updates. */}
      {renderPrint?.(localValue !== prevValue ? localValue : value)}
    </>
  );
};
