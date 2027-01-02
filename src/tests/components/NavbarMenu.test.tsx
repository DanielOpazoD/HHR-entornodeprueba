// @vitest-environment jsdom
/**
 * NavbarMenu Component Tests
 * Tests for the simplified Hospital Hanga Roa brand home button.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NavbarMenu } from '@/components/layout/NavbarShell';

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
