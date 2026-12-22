// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ReminderBadge } from '@/features/reminders/components/ReminderBadge';
import { useReminderCenter } from '@/context/reminderCenterContextContract';

vi.mock('@/context/reminderCenterContextContract', () => ({
  useReminderCenter: vi.fn(),
}));

describe('ReminderBadge', () => {
  it('keeps a stable notification slot while the reminder center is bootstrapping', () => {
    vi.mocked(useReminderCenter).mockReturnValue({
      unreadCount: 0,
      hasUrgentUnread: false,
      loading: true,
      isAvailable: false,
      openCenter: vi.fn(),
    } as never);

    render(<ReminderBadge />);

    const button = screen.getByRole('button', { name: /abrir avisos/i });
    expect(button).toHaveClass('h-8');
    expect(button).toHaveClass('w-[58px]');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('reminder-badge-count')).toHaveClass('w-5');
  });

  it('visually quiets the zero count while keeping it readable and removes urgent pulsing', () => {
    vi.mocked(useReminderCenter).mockReturnValue({
      unreadCount: 0,
      hasUrgentUnread: false,
      loading: false,
      isAvailable: true,
      openCenter: vi.fn(),
    } as never);

    const { rerender } = render(<ReminderBadge />);
    expect(screen.getByTestId('reminder-badge-count')).toHaveTextContent('0');
    expect(screen.getByTestId('reminder-badge-count')).toHaveClass('sr-only');

    vi.mocked(useReminderCenter).mockReturnValue({
      unreadCount: 2,
      hasUrgentUnread: true,
      loading: false,
      isAvailable: true,
      openCenter: vi.fn(),
    } as never);
    rerender(<ReminderBadge />);
    expect(screen.getByTestId('reminder-badge-count')).toHaveTextContent('2');
    expect(screen.getByTestId('reminder-badge-count')).not.toHaveClass('sr-only');
    expect(document.querySelector('.animate-pulse')).toBeNull();
  });
});
