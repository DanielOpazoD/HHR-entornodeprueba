// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DebouncedTextarea } from '@/features/handoff/components/DebouncedTextarea';

describe('DebouncedTextarea', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not push stale localValue on blur when focused without typing and remote value changed', () => {
    const onChangeValue = vi.fn();
    const { rerender } = render(
      <DebouncedTextarea value="Nota inicial" onChangeValue={onChangeValue} debounceMs={1000} />
    );
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;

    fireEvent.focus(textarea);
    expect(textarea.value).toBe('Nota inicial');

    // Remote handoff update arrives while focused
    rerender(
      <DebouncedTextarea
        value="Nota actualizada por otro turno"
        onChangeValue={onChangeValue}
        debounceMs={1000}
      />
    );
    expect(textarea.value).toBe('Nota inicial');

    // Blur without typing must adopt remote value and never overwrite it
    fireEvent.blur(textarea);

    expect(onChangeValue).not.toHaveBeenCalled();
    expect(textarea.value).toBe('Nota actualizada por otro turno');
  });

  it('flushes a pending user edit on blur and cancels the debounce timer', () => {
    const onChangeValue = vi.fn();
    render(
      <DebouncedTextarea value="Nota inicial" onChangeValue={onChangeValue} debounceMs={1000} />
    );
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;

    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: 'Nota editada' } });
    fireEvent.blur(textarea);

    expect(onChangeValue).toHaveBeenCalledTimes(1);
    expect(onChangeValue).toHaveBeenCalledWith('Nota editada');

    vi.advanceTimersByTime(1500);
    expect(onChangeValue).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite a remote update on blur after an earlier debounced edit already flushed', () => {
    const onChangeValue = vi.fn();
    const { rerender } = render(
      <DebouncedTextarea value="Nota A" onChangeValue={onChangeValue} debounceMs={500} />
    );
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;

    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: 'Nota AB' } });
    vi.advanceTimersByTime(500);
    expect(onChangeValue).toHaveBeenCalledTimes(1);
    expect(onChangeValue).toHaveBeenCalledWith('Nota AB');

    // Another station appends a note while this textarea remains focused
    rerender(
      <DebouncedTextarea
        value="Nota AB + complemento remoto"
        onChangeValue={onChangeValue}
        debounceMs={500}
      />
    );

    fireEvent.blur(textarea);
    expect(onChangeValue).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('Nota AB + complemento remoto');
  });

  it('flushes pending debounced edit on unmount', () => {
    const onChangeValue = vi.fn();
    const { unmount } = render(
      <DebouncedTextarea value="Base" onChangeValue={onChangeValue} debounceMs={1000} />
    );
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement;

    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: 'Base + borrador' } });
    unmount();

    expect(onChangeValue).toHaveBeenCalledTimes(1);
    expect(onChangeValue).toHaveBeenCalledWith('Base + borrador');
  });
});
