// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { NavbarTabs } from '@/components/layout/NavbarTabs';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';

vi.unmock('@/context/AuthContext');
const render = createAuthRender(createTestAuthValue({ role: 'admin' }));

const props = {
  currentModule: 'CENSUS' as const,
  onModuleChange: vi.fn(),
  visibleModules: ['CENSUS', 'ANALYTICS', 'NURSING_HANDOFF', 'CONFIGURATION'] as const,
  censusViewMode: 'REGISTER' as const,
  setCensusViewMode: vi.fn(),
};

describe('Navbar B1 disclosure and selection', () => {
  beforeEach(() => vi.clearAllMocks());

  it('announces the active clinical module and maps CUDYR to the current census entry', () => {
    const { rerender } = render(<NavbarTabs {...props} />);
    const census = screen.getByRole('button', { name: 'Censo Diario' });
    const nursing = screen.getByRole('button', { name: 'Entrega Turno Enfermería' });
    expect(census).toHaveAttribute('aria-current', 'page');
    expect(nursing).not.toHaveAttribute('aria-current');

    rerender(<NavbarTabs {...props} currentModule="CUDYR" />);
    expect(census).toHaveAttribute('aria-current', 'page');
    expect(nursing).not.toHaveAttribute('aria-current');
  });

  it('announces Administración as active for any unified admin workspace module', () => {
    render(<NavbarTabs {...props} currentModule="CONFIGURATION" />);
    expect(screen.getByRole('button', { name: 'Administración' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(screen.getByRole('button', { name: 'Censo Diario' })).not.toHaveAttribute(
      'aria-current'
    );
  });

  it('does not expose unauthorized tabs outside supplied modules', () => {
    render(<NavbarTabs {...props} visibleModules={['CENSUS']} />);
    expect(screen.getByRole('button', { name: 'Censo Diario' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Entrega Turno Enfermería' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Administración' })).toBeNull();
  });

  it('does not steal focus from a directly selected tab', () => {
    render(<NavbarTabs {...props} />);
    const nursing = screen.getByRole('button', { name: 'Entrega Turno Enfermería' });
    nursing.focus();
    fireEvent.click(nursing);
    expect(nursing).toHaveFocus();
    expect(props.onModuleChange).toHaveBeenCalledWith('NURSING_HANDOFF');
  });
});
