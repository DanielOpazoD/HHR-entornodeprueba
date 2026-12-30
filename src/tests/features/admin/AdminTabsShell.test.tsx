// @vitest-environment jsdom
import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BellRing, Database, MessageSquare } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { AdminTabsShell } from '@/features/admin/components/internal/AdminTabsShell';

const Counter: React.FC<{ name: string }> = ({ name }) => {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount(value => value + 1)}>
      {name} {count}
    </button>
  );
};

const buildShellElement = (contentClassName?: string, initialTabId?: string) => (
  <AdminTabsShell
    title="Observabilidad"
    icon={MessageSquare}
    initialTabId={initialTabId}
    contentClassName={contentClassName}
    tabs={[
      {
        id: 'FIRST',
        label: 'Primera',
        icon: BellRing,
        content: <Counter name="uno" />,
      },
      {
        id: 'SECOND',
        label: 'Segunda',
        icon: Database,
        content: <Counter name="dos" />,
      },
    ]}
  />
);

const renderShell = (contentClassName?: string, initialTabId?: string) =>
  render(buildShellElement(contentClassName, initialTabId));

describe('AdminTabsShell', () => {
  it('shows the title and opens on the first tab with teal active styling', () => {
    renderShell();

    expect(screen.getByRole('heading', { level: 1, name: 'Observabilidad' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Primera' })).toHaveClass(
      'bg-teal-50',
      'text-teal-800'
    );
    expect(screen.getByRole('button', { name: 'Segunda' })).not.toHaveClass('bg-teal-50');
    expect(screen.getByRole('button', { name: 'uno 0' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^dos/ })).not.toBeInTheDocument();
  });

  it('respects initialTabId on mount and resets when initialTabId changes or clears', async () => {
    const user = userEvent.setup();
    const { rerender } = renderShell(undefined, 'SECOND');

    expect(screen.getByRole('button', { name: 'Segunda' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'dos 0' })).toBeInTheDocument();

    // User switches manually to the first tab
    await user.click(screen.getByRole('button', { name: 'Primera' }));
    expect(screen.getByRole('button', { name: 'Primera' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'uno 0' })).toBeInTheDocument();

    // Updating initialTabId to a new value triggers the reset branch
    rerender(buildShellElement(undefined, 'FIRST'));
    expect(screen.getByRole('button', { name: 'Primera' })).toHaveAttribute('aria-pressed', 'true');

    rerender(buildShellElement(undefined, 'SECOND'));
    expect(screen.getByRole('button', { name: 'Segunda' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'dos 0' })).toBeInTheDocument();

    // Clearing initialTabId falls back to the default first tab
    rerender(buildShellElement(undefined, undefined));
    expect(screen.getByRole('button', { name: 'Primera' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'uno 0' })).toBeInTheDocument();
  });

  it('switches content and starts the new tab fresh', async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole('button', { name: 'uno 0' }));
    expect(screen.getByRole('button', { name: 'uno 1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Segunda' }));
    expect(screen.getByRole('button', { name: 'dos 0' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Segunda' })).toHaveClass('bg-teal-50');

    await user.click(screen.getByRole('button', { name: 'Primera' }));
    expect(screen.getByRole('button', { name: 'uno 0' })).toBeInTheDocument();
  });

  it('hides the redundant tab strip when only one tab is configured', () => {
    render(
      <AdminTabsShell
        title="Comunicación"
        icon={MessageSquare}
        tabs={[
          {
            id: 'ONLY',
            label: 'Avisos al personal',
            icon: BellRing,
            content: <Counter name="solo" />,
          },
        ]}
      />
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Comunicación' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Avisos al personal' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'solo 0' })).toBeInTheDocument();
  });
});
