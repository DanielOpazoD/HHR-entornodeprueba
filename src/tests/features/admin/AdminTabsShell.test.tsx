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

const renderShell = (contentClassName?: string) =>
  render(
    <AdminTabsShell
      title="Comunicación"
      icon={MessageSquare}
      contentClassName={contentClassName}
      tabs={[
        {
          id: 'FIRST',
          label: 'Primera',
          icon: BellRing,
          color: 'text-amber-400',
          content: <Counter name="uno" />,
        },
        {
          id: 'SECOND',
          label: 'Segunda',
          icon: Database,
          color: 'text-sky-400',
          content: <Counter name="dos" />,
        },
      ]}
    />
  );

describe('AdminTabsShell', () => {
  it('shows the title and opens on the first tab', () => {
    renderShell();

    expect(screen.getByRole('heading', { level: 1, name: 'Comunicación' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Primera' })).toHaveClass('bg-slate-900');
    expect(screen.getByRole('button', { name: 'Segunda' })).not.toHaveClass('bg-slate-900');
    expect(screen.getByRole('button', { name: 'uno 0' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^dos/ })).not.toBeInTheDocument();
  });

  it('uses a sober monochrome icon palette for active and inactive tabs', () => {
    renderShell();

    const firstIcon = screen.getByRole('button', { name: 'Primera' }).querySelector('svg');
    const secondIcon = screen.getByRole('button', { name: 'Segunda' }).querySelector('svg');
    expect(firstIcon).toHaveClass('text-white');
    expect(secondIcon).toHaveClass('text-slate-500');
    expect(secondIcon).not.toHaveClass('text-sky-400');
  });

  it('switches content and starts the new tab fresh', async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(screen.getByRole('button', { name: 'uno 0' }));
    expect(screen.getByRole('button', { name: 'uno 1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Segunda' }));
    expect(screen.getByRole('button', { name: 'dos 0' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Segunda' })).toHaveClass('bg-slate-900');

    await user.click(screen.getByRole('button', { name: 'Primera' }));
    expect(screen.getByRole('button', { name: 'uno 0' })).toBeInTheDocument();
  });

  it('adds the page layout classes to the content area without slow entry transitions', () => {
    renderShell('max-w-[1200px] mx-auto px-4 py-6');

    const contentContainer = screen.getByRole('button', { name: 'uno 0' }).parentElement;
    expect(contentContainer).toHaveClass('max-w-[1200px]', 'px-4');
    expect(contentContainer).not.toHaveClass('animate-in', 'duration-500');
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
            color: 'text-amber-400',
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
