// @vitest-environment jsdom
import { DebouncedInput } from '@/components/ui/DebouncedInput';
import { normalizeTime24Input, Time24Input } from '@/components/ui/Time24Input';
import { Button } from '@/components/ui/base/Button';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('Button', () => {
  describe('Shared action controls', () => {
    it('preserves the action, form type and forwarded keyboard focus', () => {
      const action = vi.fn();
      const ref = React.createRef<HTMLButtonElement>();
      render(
        <Button ref={ref} type="button" onClick={action}>
          Guardar borrador
        </Button>
      );
      const button = screen.getByRole('button', { name: 'Guardar borrador' });
      expect(button).toHaveAttribute('type', 'button');
      ref.current?.focus();
      expect(button).toHaveFocus();
      fireEvent.click(button);
      expect(action).toHaveBeenCalledTimes(1);
    });

    it('prevents repeated activation and keeps the accessible label while loading', () => {
      const action = vi.fn();
      const { rerender } = render(
        <Button isLoading onClick={action}>
          Generar PDF
        </Button>
      );
      const button = screen.getByRole('button', { name: 'Generar PDF' });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('aria-busy', 'true');
      fireEvent.click(button);
      expect(action).not.toHaveBeenCalled();
      rerender(<Button onClick={action}>Generar PDF</Button>);
      expect(button).toBeEnabled();
      fireEvent.click(button);
      expect(action).toHaveBeenCalledTimes(1);
    });

    it('retains disabled, custom styling, native attributes and right-hand icons', () => {
      render(
        <Button
          disabled
          variant="outline"
          size="icon"
          aria-label="Descargar"
          className="custom"
          icon={<span data-testid="icon">↓</span>}
          iconPosition="right"
        />
      );
      expect(screen.getByRole('button', { name: 'Descargar' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Descargar' })).toHaveClass('custom');
      expect(screen.getByTestId('icon')).toBeInTheDocument();
    });
  });
});

describe('DebouncedInput', () => {
  describe('DebouncedInput', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('debounces onChange while the user types and fires once with the final value', () => {
      const handleChange = vi.fn();
      render(<DebouncedInput value="" onChange={handleChange} debounceMs={500} />);
      const input = screen.getByRole('textbox') as HTMLInputElement;

      fireEvent.change(input, { target: { value: 'A' } });
      fireEvent.change(input, { target: { value: 'AB' } });
      fireEvent.change(input, { target: { value: 'ABC' } });

      expect(handleChange).not.toHaveBeenCalled();
      vi.advanceTimersByTime(500);
      expect(handleChange).toHaveBeenCalledTimes(1);
      expect(handleChange).toHaveBeenCalledWith('ABC');
    });

    it('flushes the pending edit on blur when the user actually typed', () => {
      const handleChange = vi.fn();
      render(<DebouncedInput value="A" onChange={handleChange} debounceMs={500} />);
      const input = screen.getByRole('textbox') as HTMLInputElement;

      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: 'AB' } });
      fireEvent.blur(input);

      expect(handleChange).toHaveBeenCalledTimes(1);
      expect(handleChange).toHaveBeenCalledWith('AB');
    });

    it('does not push a stale localValue on blur when the user did not type', () => {
      // Reproduces the multi-tab truncation bug: the input is focused (e.g.
      // the user clicked into it in tab B before switching to tab A). While
      // focused, the prop value is updated externally (subscription
      // delivers the longer text saved in tab A). The user returns and
      // blurs without typing. The component must NOT push the stale
      // localValue back, since that would silently revert the remote
      // update.
      const handleChange = vi.fn();
      const { rerender } = render(
        <DebouncedInput value="Adenopatias retroperit" onChange={handleChange} debounceMs={500} />
      );
      const input = screen.getByRole('textbox') as HTMLInputElement;

      // Tab B: input gets focus.
      fireEvent.focus(input);
      expect(input.value).toBe('Adenopatias retroperit');

      // Tab A saves the full diagnosis; subscription updates the prop
      // while tab B's input is still focused. localValue must remain the
      // stale snapshot (this is the existing "preserve while focused"
      // contract that prevents focus loss during typing).
      rerender(
        <DebouncedInput
          value="Adenopatias retroperitoneales en estudio"
          onChange={handleChange}
          debounceMs={500}
        />
      );
      expect(input.value).toBe('Adenopatias retroperit');

      // User returns and clicks elsewhere → blur fires WITHOUT having
      // typed anything in this focus session. The fix: do not push
      // localValue, and adopt the remote value into the visible input.
      fireEvent.blur(input);

      expect(handleChange).not.toHaveBeenCalled();
      expect(input.value).toBe('Adenopatias retroperitoneales en estudio');
    });

    it('cancels the pending debounce when blur fires', () => {
      const handleChange = vi.fn();
      render(<DebouncedInput value="" onChange={handleChange} debounceMs={500} />);
      const input = screen.getByRole('textbox') as HTMLInputElement;

      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: 'AB' } });
      fireEvent.blur(input);

      // Blur fired the flush already (1 call). Advancing the timer must
      // not trigger a second call from the cancelled debounce.
      expect(handleChange).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1000);
      expect(handleChange).toHaveBeenCalledTimes(1);
    });

    it('adopts the prop value when the input is unfocused and the prop changes', () => {
      const handleChange = vi.fn();
      const { rerender } = render(
        <DebouncedInput value="initial" onChange={handleChange} debounceMs={500} />
      );
      const input = screen.getByRole('textbox') as HTMLInputElement;
      expect(input.value).toBe('initial');

      // Remote update while not focused.
      rerender(<DebouncedInput value="updated" onChange={handleChange} debounceMs={500} />);
      expect(input.value).toBe('updated');
      expect(handleChange).not.toHaveBeenCalled();
    });

    it('resets the user-edited flag between focus sessions so a later blur does not push stale data', () => {
      const handleChange = vi.fn();
      const { rerender } = render(
        <DebouncedInput value="A" onChange={handleChange} debounceMs={500} />
      );
      const input = screen.getByRole('textbox') as HTMLInputElement;

      // First focus session: user types and blurs.
      fireEvent.focus(input);
      fireEvent.change(input, { target: { value: 'AB' } });
      fireEvent.blur(input);
      expect(handleChange).toHaveBeenCalledTimes(1);

      // Remote update lands while unfocused.
      rerender(<DebouncedInput value="REMOTE" onChange={handleChange} debounceMs={500} />);

      // Second focus session: user does not type.
      fireEvent.focus(input);
      fireEvent.blur(input);

      // No additional onChange — the flag is properly reset on focus and
      // blur from the previous session does not leak.
      expect(handleChange).toHaveBeenCalledTimes(1);
    });

    it('flushes a pending user edit on unmount by default and skips flush when flushOnUnmount is false', () => {
      const handleFlush = vi.fn();
      const first = render(<DebouncedInput value="A" onChange={handleFlush} debounceMs={500} />);
      const firstInput = screen.getByRole('textbox') as HTMLInputElement;
      fireEvent.focus(firstInput);
      fireEvent.change(firstInput, { target: { value: 'AB' } });
      first.unmount();
      expect(handleFlush).toHaveBeenCalledExactlyOnceWith('AB');

      const handleDiscard = vi.fn();
      const second = render(
        <DebouncedInput
          value="A"
          onChange={handleDiscard}
          debounceMs={500}
          flushOnUnmount={false}
        />
      );
      const secondInput = screen.getByRole('textbox') as HTMLInputElement;
      fireEvent.focus(secondInput);
      fireEvent.change(secondInput, { target: { value: 'AC' } });
      second.unmount();
      expect(handleDiscard).not.toHaveBeenCalled();
    });
  });
});

describe('Time24Input', () => {
  describe('normalizeTime24Input', () => {
    it('normalizes 24-hour shorthand drafts to HH:mm', () => {
      expect(normalizeTime24Input('')).toBe('');
      expect(normalizeTime24Input('22:00')).toBe('22:00');
      expect(normalizeTime24Input('2200')).toBe('22:00');
      expect(normalizeTime24Input('0000')).toBe('00:00');
      expect(normalizeTime24Input('9:5')).toBe('09:05');
      expect(normalizeTime24Input('930')).toBe('09:30');
      expect(normalizeTime24Input('9')).toBe('09:00');
      expect(normalizeTime24Input('23')).toBe('23:00');
    });

    it('rejects out-of-range or malformed times', () => {
      expect(normalizeTime24Input('24:00')).toBeNull();
      expect(normalizeTime24Input('25:10')).toBeNull();
      expect(normalizeTime24Input('12:60')).toBeNull();
      expect(normalizeTime24Input('9999')).toBeNull();
      expect(normalizeTime24Input('10:00 PM')).toBeNull();
    });
  });

  describe('Time24Input', () => {
    it('renders a 24-hour text input instead of native AM/PM time input', () => {
      render(<Time24Input aria-label="Hora de egreso" value="22:00" onValueChange={vi.fn()} />);

      const input = screen.getByLabelText('Hora de egreso') as HTMLInputElement;
      expect(input.type).toBe('text');
      expect(input.value).toBe('22:00');
      expect(input.placeholder).toBe('22:00');
    });

    it('inserts colon while typing 4 digits and emits valid HH:mm immediately', () => {
      const onValueChange = vi.fn();
      render(<Time24Input aria-label="Hora" value="" onValueChange={onValueChange} />);

      const input = screen.getByLabelText('Hora') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '2200' } });

      expect(input.value).toBe('22:00');
      expect(onValueChange).toHaveBeenCalledWith('22:00');
    });

    it('normalizes shorthand input on blur and emits the normalized 24-hour value', () => {
      const onValueChange = vi.fn();
      render(<Time24Input aria-label="Hora" value="" onValueChange={onValueChange} />);

      const input = screen.getByLabelText('Hora') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '9:5' } });
      expect(onValueChange).not.toHaveBeenCalled();

      fireEvent.blur(input);
      expect(input.value).toBe('09:05');
      expect(onValueChange).toHaveBeenCalledWith('09:05');
    });

    it('validates against maxTime and flags out-of-range 24h entries', () => {
      const onValueChange = vi.fn();
      render(
        <Time24Input aria-label="Hora" value="" maxTime="21:30" onValueChange={onValueChange} />
      );

      const input = screen.getByLabelText('Hora') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '22:00' } });
      expect(input.validationMessage).toBe('La hora no puede superar 21:30.');

      fireEvent.change(input, { target: { value: '21:15' } });
      expect(input.validationMessage).toBe('');
    });

    it('allows clearing the value back to empty string', () => {
      const onValueChange = vi.fn();
      render(<Time24Input aria-label="Hora" value="14:30" onValueChange={onValueChange} />);

      const input = screen.getByLabelText('Hora') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '' } });

      expect(input.value).toBe('');
      expect(onValueChange).toHaveBeenCalledWith('');
    });

    it('commits shorthand drafts on Enter and prevents submitting a stale value in the same tick', () => {
      const onValueChange = vi.fn();
      render(<Time24Input aria-label="Hora" value="14:00" onValueChange={onValueChange} />);

      const input = screen.getByLabelText('Hora') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '9' } });
      expect(onValueChange).not.toHaveBeenCalled();

      const notPrevented = fireEvent.keyDown(input, { key: 'Enter' });
      expect(notPrevented).toBe(false);
      expect(input.value).toBe('09:00');
      expect(onValueChange).toHaveBeenCalledWith('09:00');
    });

    it('blocks Enter submission on malformed drafts and lets already-committed valid times submit', () => {
      const onValueChange = vi.fn();
      const { rerender } = render(
        <Time24Input aria-label="Hora" value="14:00" onValueChange={onValueChange} />
      );

      const input = screen.getByLabelText('Hora') as HTMLInputElement;
      fireEvent.change(input, { target: { value: '99' } });
      expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
      expect(onValueChange).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: '09:30' } });
      expect(onValueChange).toHaveBeenCalledWith('09:30');
      rerender(<Time24Input aria-label="Hora" value="09:30" onValueChange={onValueChange} />);
      expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    });
  });
});
