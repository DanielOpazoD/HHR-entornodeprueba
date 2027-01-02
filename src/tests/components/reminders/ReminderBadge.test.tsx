// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ReminderBadge } from '@/features/reminders/components/ReminderBadge';
import {
  ReminderCenterContext,
  unavailableReminderCenterValue,
  type ReminderCenterContextValue,
} from '@/context/reminderCenterContextContract';

const withReminderCenter = (overrides: Partial<ReminderCenterContextValue>) => (
  <ReminderCenterContext.Provider
    value={{ ...unavailableReminderCenterValue, openCenter: vi.fn(), ...overrides }}
  >
    <ReminderBadge />
  </ReminderCenterContext.Provider>
);

describe('ReminderBadge', () => {
  it('keeps a stable notification slot while the reminder center is bootstrapping', () => {
    render(
      withReminderCenter({
        unreadCount: 0,
        hasUrgentUnread: false,
        loading: true,
        isAvailable: false,
      })
    );

    const button = screen.getByRole('button', { name: /abrir avisos/i });
    expect(button).toHaveClass('h-8');
    expect(button).toHaveClass('w-[58px]');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('reminder-badge-count')).toHaveClass('w-5');
  });

  it('visually quiets the zero count while keeping it readable and removes urgent pulsing', () => {
    const { rerender } = render(
      withReminderCenter({
        unreadCount: 0,
        hasUrgentUnread: false,
        loading: false,
        isAvailable: true,
      })
    );
    expect(screen.getByTestId('reminder-badge-count')).toHaveTextContent('0');
    expect(screen.getByTestId('reminder-badge-count')).toHaveClass('sr-only');

    rerender(
      withReminderCenter({
        unreadCount: 2,
        hasUrgentUnread: true,
        loading: false,
        isAvailable: true,
      })
    );
    expect(screen.getByTestId('reminder-badge-count')).toHaveTextContent('2');
    expect(screen.getByTestId('reminder-badge-count')).not.toHaveClass('sr-only');
    expect(document.querySelector('.animate-pulse')).toBeNull();
  });
});
