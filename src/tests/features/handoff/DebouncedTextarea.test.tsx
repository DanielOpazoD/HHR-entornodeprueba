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

  it.each(['undo', 'remote'])('skips redundant writes after %s', reason => {
    const save = vi.fn();
    const { rerender } = render(<DebouncedTextarea value="A" onChangeValue={save} />);
    const field = screen.getByRole('textbox');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'AB' } });
    if (reason === 'undo') fireEvent.change(field, { target: { value: 'A' } });
    else rerender(<DebouncedTextarea value="AB" onChangeValue={save} />);

    vi.advanceTimersByTime(1000);
    fireEvent.blur(field);
    expect(save).not.toHaveBeenCalled();
  });

  it('prints pending edits immediately and otherwise uses the latest remote note', () => {
    const save = vi.fn();
    const note = (value: string) => (
      <DebouncedTextarea
        value={value}
        onChangeValue={save}
        renderPrint={text => <output>{text}</output>}
      />
    );
    const { rerender } = render(note('A'));
    const field = screen.getByRole('textbox');
    fireEvent.focus(field);
    rerender(note('B'));
    expect(screen.getByRole('status')).toHaveTextContent('B');
    fireEvent.change(field, { target: { value: 'AC' } });
    expect(screen.getByRole('status')).toHaveTextContent('AC');
    expect(save).not.toHaveBeenCalled();
    rerender(note('AC'));
    rerender(note('D'));
    expect(screen.getByRole('status')).toHaveTextContent('D');
    vi.advanceTimersByTime(1000);
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['pagehide', 'hidden'])('flushes only once on %s and keeps editing', reason => {
    const save = vi.fn();
    const { unmount } = render(<DebouncedTextarea value="A" onChangeValue={save} />);
    const field = screen.getByRole('textbox');
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'AB' } });
    if (reason === 'hidden') {
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      expect(save).not.toHaveBeenCalled();
      visibility.mockReturnValue('hidden');
      fireEvent(document, new Event('visibilitychange'));
      visibility.mockRestore();
    } else fireEvent(window, new Event('pagehide'));

    expect(save).toHaveBeenCalledWith('AB');
    vi.advanceTimersByTime(1000);
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.change(field, { target: { value: 'ABC' } });
    fireEvent.blur(field);
    unmount();
    expect(save.mock.calls).toEqual([['AB'], ['ABC']]);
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
