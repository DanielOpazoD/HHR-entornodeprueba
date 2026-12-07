// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import NursingPasswordDialog from '@/components/layout/NursingPasswordDialog';

describe('NursingPasswordDialog', () => {
  it('opens over the whole page, outside the navbar that would cut it off', () => {
    render(
      <nav style={{ transform: 'translateZ(0)' }} data-testid="navbar">
        <NursingPasswordDialog onClose={vi.fn()} />
      </nav>
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog.parentElement).toBe(document.body);
    expect(screen.getByTestId('navbar')).not.toContainElement(dialog);
  });

  it('closes when pressing Escape', () => {
    const onClose = vi.fn();
    render(<NursingPasswordDialog onClose={onClose} />);
    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
