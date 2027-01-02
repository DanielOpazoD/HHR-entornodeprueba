// @vitest-environment jsdom
/**
 * Navbar Navigation Tests
 * Covers the Hospital Hanga Roa brand home button and NavbarTabs module selection.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NavbarMenu } from '@/components/layout/NavbarShell';
import { NavbarTabs } from '@/components/layout/NavbarTabs';
import { createAuthRender, createTestAuthValue } from '@/tests/support/authTestContext';

vi.unmock('@/context/AuthContext');
const renderWithAuth = createAuthRender(createTestAuthValue({ role: 'admin' }));

describe('NavbarMenu', () => {
  const setModule = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the Hospital Hanga Roa brand logo and name without any dropdown chrome', () => {
    render(<NavbarMenu currentModule="CENSUS" setModule={setModule} />);

    const brandButton = screen.getByTestId('navbar-brand-trigger');
    expect(brandButton).toBeInTheDocument();
    expect(screen.getByText('Hospital Hanga Roa')).toBeInTheDocument();
    expect(brandButton).not.toHaveAttribute('aria-expanded');
    expect(brandButton).not.toHaveAttribute('aria-controls');
  });

  it('navigates back to CENSUS when clicked from another module', () => {
    render(<NavbarMenu currentModule="ANALYTICS" setModule={setModule} />);

    fireEvent.click(screen.getByTestId('navbar-brand-trigger'));
    expect(setModule).toHaveBeenCalledWith('CENSUS');
  });

  it('does not re-trigger navigation when already on CENSUS', () => {
    render(<NavbarMenu currentModule="CENSUS" setModule={setModule} />);

    fireEvent.click(screen.getByTestId('navbar-brand-trigger'));
    expect(setModule).not.toHaveBeenCalled();
  });
});

describe('Navbar B1 disclosure and selection', () => {
  const props = {
    currentModule: 'CENSUS' as const,
    onModuleChange: vi.fn(),
    visibleModules: ['CENSUS', 'ANALYTICS', 'NURSING_HANDOFF', 'CONFIGURATION'] as const,
    censusViewMode: 'REGISTER' as const,
    setCensusViewMode: vi.fn(),
  };

  beforeEach(() => vi.clearAllMocks());

  it('announces the active clinical module and maps CUDYR to the current census entry', () => {
    const { rerender } = renderWithAuth(<NavbarTabs {...props} />);
    const census = screen.getByRole('button', { name: 'Censo Diario' });
    const nursing = screen.getByRole('button', { name: 'Entrega Turno Enfermería' });
    expect(census).toHaveAttribute('aria-current', 'page');
    expect(nursing).not.toHaveAttribute('aria-current');

    rerender(<NavbarTabs {...props} currentModule="CUDYR" />);
    expect(census).toHaveAttribute('aria-current', 'page');
    expect(nursing).not.toHaveAttribute('aria-current');
  });

  it('announces Administración as active for any unified admin workspace module', () => {
    renderWithAuth(<NavbarTabs {...props} currentModule="CONFIGURATION" />);
    expect(screen.getByRole('button', { name: 'Administración' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(screen.getByRole('button', { name: 'Censo Diario' })).not.toHaveAttribute(
      'aria-current'
    );
  });

  it('does not expose unauthorized tabs outside supplied modules', () => {
    renderWithAuth(<NavbarTabs {...props} visibleModules={['CENSUS']} />);
    expect(screen.getByRole('button', { name: 'Censo Diario' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Entrega Turno Enfermería' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Administración' })).toBeNull();
  });

  it('does not steal focus from a directly selected tab', () => {
    renderWithAuth(<NavbarTabs {...props} />);
    const nursing = screen.getByRole('button', { name: 'Entrega Turno Enfermería' });
    nursing.focus();
    fireEvent.click(nursing);
    expect(nursing).toHaveFocus();
    expect(props.onModuleChange).toHaveBeenCalledWith('NURSING_HANDOFF');
  });
});
