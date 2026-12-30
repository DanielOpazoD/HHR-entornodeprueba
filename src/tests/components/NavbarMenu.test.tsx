// @vitest-environment jsdom
/**
 * NavbarMenu Component Tests
 * Tests for the extracted navbar menu dropdown component.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NavbarMenu } from '@/components/layout/NavbarMenu';

let mockRole = 'admin';

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ role: mockRole }),
}));

describe('NavbarMenu', () => {
  const defaultProps = {
    currentModule: 'CENSUS' as const,
    setModule: vi.fn(),
    visibleModules: [
      'CENSUS',
      'DATA',
      'CONFIGURATION',
      'DIAGNOSTICS',
      'COMMUNICATIONS',
      'DATA_MAINTENANCE',
      'PATIENT_MASTER_INDEX',
      'BACKUP_FILES',
    ] as const,
  };

  const openMenu = () => {
    fireEvent.click(screen.getByRole('button', { name: /hospital hanga roa/i }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRole = 'admin';
  });

  it('renders brand logo and name', () => {
    render(<NavbarMenu {...defaultProps} />);

    expect(screen.getByText('Hospital Hanga Roa')).toBeInTheDocument();
    expect(screen.queryByText('MODO PRUEBA BETA')).not.toBeInTheDocument();
  });

  it('opens menu when brand button is clicked', () => {
    render(<NavbarMenu {...defaultProps} />);
    openMenu();

    expect(screen.getByText('Configuración')).toBeInTheDocument();
  });

  it('returns focus to the hospital button on Escape from a link', () => {
    render(<NavbarMenu {...defaultProps} />);
    openMenu();
    const trigger = screen.getByRole('button', { name: /hospital hanga roa/i });
    const menu = screen.getByRole('group', { name: 'Hospital Hanga Roa' });
    expect(trigger).toHaveAttribute('aria-controls', menu.id);
    const link = screen.getByRole('link', { name: 'Recetas — Visor' });
    link.focus();
    fireEvent.keyDown(link, { key: 'Escape' });
    expect(menu).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('shows admin-only items for admin users', () => {
    mockRole = 'admin';
    render(<NavbarMenu {...defaultProps} />);
    openMenu();

    expect(screen.getByText('Datos')).toBeInTheDocument();
    expect(screen.getByText('Configuración')).toBeInTheDocument();
    expect(screen.getByText('Observabilidad')).toBeInTheDocument();
    expect(screen.getByText('Comunicación')).toBeInTheDocument();
  });

  it('hides admin items and does not open an empty menu for viewer users', () => {
    mockRole = 'viewer';
    render(<NavbarMenu {...defaultProps} visibleModules={['CENSUS']} />);
    const brandButton = screen.getByRole('button', { name: /hospital hanga roa/i });
    expect(brandButton).not.toHaveAttribute('aria-haspopup');
    openMenu();

    expect(document.querySelector('.fixed.inset-0')).toBeNull();
    expect(screen.queryByText('Datos')).not.toBeInTheDocument();
    expect(screen.queryByText('Configuración')).not.toBeInTheDocument();
    expect(screen.queryByText('Observabilidad')).not.toBeInTheDocument();
  });

  it('shows both prescription modules for hospital nurses without a leading divider', () => {
    mockRole = 'nurse_hospital';
    render(<NavbarMenu {...defaultProps} visibleModules={['CENSUS']} />);
    openMenu();

    expect(screen.getByText('Recetas — Visor')).toBeInTheDocument();
    expect(screen.getByText('Recetas — Configuración (QR/PIN)')).toBeInTheDocument();
    expect(document.querySelector('.h-px')).toBeNull();
  });

  it('closes menu when backdrop is clicked', () => {
    render(<NavbarMenu {...defaultProps} />);
    openMenu();

    // Click on backdrop (fixed inset element)
    const backdrop = document.querySelector('.fixed.inset-0');
    if (backdrop) {
      fireEvent.click(backdrop);
      expect(screen.queryByText('Configuración')).not.toBeInTheDocument();
    }
  });

  it('shows System Diagnostics (Monitor de Errores) for admin users', () => {
    mockRole = 'admin';
    render(<NavbarMenu {...defaultProps} />);
    openMenu();

    expect(screen.getByText('Observabilidad')).toBeInTheDocument();
  });

  it('changes module when clicking a system module entry', () => {
    render(<NavbarMenu {...defaultProps} />);
    openMenu();

    fireEvent.click(screen.getByText('Comunicación'));

    expect(defaultProps.setModule).toHaveBeenCalledWith('COMMUNICATIONS');
  });

  it('changes module when clicking the settings entry', () => {
    render(<NavbarMenu {...defaultProps} />);
    openMenu();

    fireEvent.click(screen.getByText('Configuración'));

    expect(defaultProps.setModule).toHaveBeenCalledWith('CONFIGURATION');
  });

  it('exposes Calculadoras y apoyo UCI for viewer users when onOpenIcu is provided', () => {
    mockRole = 'viewer';
    const onOpenIcu = vi.fn();
    render(<NavbarMenu {...defaultProps} visibleModules={['CENSUS']} onOpenIcu={onOpenIcu} />);
    openMenu();

    const icuButton = screen.getByRole('button', { name: 'Calculadoras y apoyo UCI' });
    expect(icuButton).toBeInTheDocument();
    expect(document.querySelector('.h-px')).toBeNull();
    fireEvent.click(icuButton);

    expect(onOpenIcu).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole('button', { name: 'Calculadoras y apoyo UCI' })
    ).not.toBeInTheDocument();
  });

  it('places a divider between admin modules and Calculadoras y apoyo UCI', () => {
    mockRole = 'admin';
    const onOpenIcu = vi.fn();
    render(<NavbarMenu {...defaultProps} onOpenIcu={onOpenIcu} />);
    openMenu();

    expect(document.querySelector('.h-px')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Calculadoras y apoyo UCI' }));
    expect(onOpenIcu).toHaveBeenCalledTimes(1);
  });
});
