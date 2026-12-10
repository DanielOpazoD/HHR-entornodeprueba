import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';

interface DebouncedTextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  value: string;
  onChangeValue: (value: string) => void;
  debounceMs?: number;
  minRows?: number;
}

/**
 * Textarea component that maintains local state while typing
 * and only syncs with parent after a debounce delay or on blur.
 * Features auto-resizing height based on content.
 */
export const DebouncedTextarea: React.FC<DebouncedTextareaProps> = ({
  value,
  onChangeValue,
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
  // True only while the user has an un-flushed edit in the current focus
  // session. Prevents a stale focused textarea from overwriting a remote
  // handoff update when blur fires without any actual user typing.
  const hasUserEditedRef = useRef(false);

  useLayoutEffect(() => {
    localValueRef.current = localValue;
    propValueRef.current = value;
    onChangeValueRef.current = onChangeValue;
  }, [localValue, value, onChangeValue]);

  // Auto-resize function
  const resizeTextarea = useCallback(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      const lineHeight = 20;
      const minHeight = lineHeight * minRows;
      textarea.style.height = `${Math.max(textarea.scrollHeight, minHeight)}px`;
    }
  }, [minRows]);

  // Sync local value with prop when not focused (State derivation pattern)
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue && !isFocused) {
    setLocalValue(value);
    setPrevValue(value);
  }

  // Trigger resize on value change
  useEffect(() => {
    resizeTextarea();
  }, [localValue, resizeTextarea]);

  // Flush any pending debounced edit on unmount so switching shifts/views never drops
  // the last typed words; date-scoped callbacks reject stale cross-date flushes.
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
        if (hasUserEditedRef.current && localValueRef.current !== propValueRef.current) {
          hasUserEditedRef.current = false;
          onChangeValueRef.current(localValueRef.current);
        }
      }
    };
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newValue = e.target.value;
    localValueRef.current = newValue;
    hasUserEditedRef.current = true;
    setLocalValue(newValue);

    // Clear existing timer
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    // Set new debounce timer
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      hasUserEditedRef.current = false;
      onChangeValueRef.current(newValue);
    }, debounceMs);
  };

  const handleBlur = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    setIsFocused(false);

    // Clear any pending debounce and sync immediately
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (hasUserEditedRef.current && localValue !== value) {
      onChangeValue(localValue);
    } else if (localValue !== value) {
      localValueRef.current = value;
      setLocalValue(value);
      setPrevValue(value);
    }

    hasUserEditedRef.current = false;

    if (props.onBlur) props.onBlur(e);
  };

  const handleFocus = (e: React.FocusEvent<HTMLTextAreaElement>) => {
    setIsFocused(true);
    hasUserEditedRef.current = false;
    if (props.onFocus) props.onFocus(e);
  };

  return (
    <textarea
      {...props}
      ref={textareaRef}
      className={`overflow-hidden resize-none ${className}`}
      value={localValue}
      onChange={handleChange}
      onBlur={handleBlur}
      onFocus={handleFocus}
      rows={minRows}
    />
  );
};
