// @vitest-environment jsdom
/**
 * NavbarTabs Component Tests
 * Tests for clinical tabs + single admin workspace entry (no utility dropdown).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { NavbarTabs } from '@/components/layout/NavbarTabs';
import { ModuleType } from '@/constants/navigationConfig';
import {
  createAuthRender,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
import type { UserRole } from '@/types/authRoleTypes';

let mockRole: UserRole = 'admin';

vi.unmock('@/context/AuthContext');
const render = createAuthRender(() =>
  createTestAuthValue({
    role: mockRole,
    currentUser: createTestAuthUser({ email: 'admin@test.com' }),
    isFirebaseConnected: true,
  })
);

describe('NavbarTabs', () => {
  const defaultProps = {
    currentModule: 'CENSUS' as ModuleType,
    onModuleChange: vi.fn(),
    visibleModules: [
      'CENSUS',
      'ANALYTICS',
      'CUDYR',
      'NURSING_HANDOFF',
      'MEDICAL_HANDOFF',
      'AUDIT',
      'CONFIGURATION',
      'AUDIT_DOCUMENTS',
    ] as const,
    censusViewMode: 'REGISTER' as const,
    setCensusViewMode: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockRole = 'admin';
  });

  it('renders clinical tabs and the single Administración entry for admin without a Más dropdown', () => {
    render(<NavbarTabs {...defaultProps} />);

    expect(screen.getByText('Censo Diario')).toBeInTheDocument();
    expect(screen.getByText('Entrega Turno Enfermería')).toBeInTheDocument();
    expect(screen.getByText('Administración')).toBeInTheDocument();
    expect(screen.queryByTitle('Más módulos')).not.toBeInTheDocument();
  });

  it('hides Administración for non-admin clinical roles', () => {
    mockRole = 'nurse_hospital';
    render(
      <NavbarTabs
        {...defaultProps}
        visibleModules={['CENSUS', 'CUDYR', 'NURSING_HANDOFF', 'AUDIT_DOCUMENTS']}
      />
    );

    expect(screen.getByText('Censo Diario')).toBeInTheDocument();
    expect(screen.getByText('Entrega Turno Enfermería')).toBeInTheDocument();
    expect(screen.queryByText('Administración')).not.toBeInTheDocument();
  });

  it('opens the unified administrative workspace on click and highlights across all admin modules', () => {
    const { rerender } = render(<NavbarTabs {...defaultProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Administración' }));
    expect(defaultProps.onModuleChange).toHaveBeenCalledWith('ANALYTICS');

    for (const mod of ['ANALYTICS', 'AUDIT', 'CONFIGURATION', 'DATA', 'DIAGNOSTICS'] as const) {
      rerender(<NavbarTabs {...defaultProps} currentModule={mod} />);
      expect(screen.getByRole('button', { name: 'Administración' }).className).toContain(
        'bg-white/[0.16]'
      );
      expect(screen.getByRole('button', { name: 'Censo Diario' }).className).not.toContain(
        'bg-white/[0.16]'
      );
    }
  });

  it('maps CUDYR and AUDIT_DOCUMENTS to Censo Diario as active tab', () => {
    const { rerender } = render(<NavbarTabs {...defaultProps} currentModule="CUDYR" />);
    expect(screen.getByRole('button', { name: 'Censo Diario' }).className).toContain(
      'bg-white/[0.16]'
    );
    expect(screen.getByRole('button', { name: 'Administración' }).className).not.toContain(
      'bg-white/[0.16]'
    );

    rerender(<NavbarTabs {...defaultProps} currentModule="AUDIT_DOCUMENTS" />);
    expect(screen.getByRole('button', { name: 'Censo Diario' }).className).toContain(
      'bg-white/[0.16]'
    );
  });

  it('reapplies register mode when clicking the main census tab', () => {
    render(
      <NavbarTabs {...defaultProps} currentModule="NURSING_HANDOFF" censusViewMode="REGISTER" />
    );

    fireEvent.click(screen.getByText('Censo Diario'));

    expect(defaultProps.onModuleChange).toHaveBeenCalledWith('CENSUS');
    expect(defaultProps.setCensusViewMode).toHaveBeenCalledWith('REGISTER');
  });

  it('prefetches module routes on pointerEnter and focus', () => {
    const onPrefetchModule = vi.fn();
    render(<NavbarTabs {...defaultProps} onPrefetchModule={onPrefetchModule} />);

    fireEvent.pointerEnter(screen.getByText('Entrega Turno Enfermería'));
    expect(onPrefetchModule).toHaveBeenCalledWith('NURSING_HANDOFF');

    fireEvent.focus(screen.getByText('Administración'));
    expect(onPrefetchModule).toHaveBeenCalledWith('ANALYTICS');
    expect(onPrefetchModule).toHaveBeenCalledWith('CONFIGURATION');
  });
});
