// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AdminWorkspaceLayout } from '@/features/admin/components/AdminWorkspaceLayout';
import type { ModuleType } from '@/constants/navigationConfig';

const ALL_ADMIN_MODULES: ModuleType[] = [
  'ANALYTICS',
  'ADMISSION_AUDIT',
  'REMINDERS',
  'COMMUNICATIONS',
  'AUDIT',
  'DIAGNOSTICS',
  'FUNCTIONS_TELEMETRY',
  'CONFIGURATION',
  'LOGIN_APPEARANCE',
  'ROLE_MANAGEMENT',
  'DATA',
  'DATA_MAINTENANCE',
  'PATIENT_MASTER_INDEX',
];

describe('AdminWorkspaceLayout', () => {
  it('renders the four logical groups and marks the active section', () => {
    const onSelectModule = vi.fn();
    render(
      <AdminWorkspaceLayout
        currentModule="ANALYTICS"
        visibleModules={ALL_ADMIN_MODULES}
        onSelectModule={onSelectModule}
      >
        <div data-testid="workspace-child">Contenido</div>
      </AdminWorkspaceLayout>
    );

    expect(screen.getByText('Gestión clínica')).toBeInTheDocument();
    expect(screen.getByText('Control y auditoría')).toBeInTheDocument();
    expect(screen.getByText('Configuración')).toBeInTheDocument();
    expect(screen.getByText('Datos')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Estadísticas' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(screen.getByTestId('workspace-child')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Inicio de sesión' }));
    expect(onSelectModule).toHaveBeenCalledWith('LOGIN_APPEARANCE');
    fireEvent.click(screen.getByRole('button', { name: 'Usuarios y permisos' }));
    expect(onSelectModule).toHaveBeenCalledWith('ROLE_MANAGEMENT');
  });

  it('highlights the unified section for legacy deep-link module aliases', () => {
    const { rerender } = render(
      <AdminWorkspaceLayout
        currentModule="COMMUNICATIONS"
        visibleModules={ALL_ADMIN_MODULES}
        onSelectModule={vi.fn()}
      >
        <div />
      </AdminWorkspaceLayout>
    );
    expect(screen.getByRole('button', { name: 'Avisos al personal' })).toHaveAttribute(
      'aria-current',
      'page'
    );

    rerender(
      <AdminWorkspaceLayout
        currentModule="FUNCTIONS_TELEMETRY"
        visibleModules={ALL_ADMIN_MODULES}
        onSelectModule={vi.fn()}
      >
        <div />
      </AdminWorkspaceLayout>
    );
    expect(screen.getByRole('button', { name: 'Observabilidad' })).toHaveAttribute(
      'aria-current',
      'page'
    );

    rerender(
      <AdminWorkspaceLayout
        currentModule="DATA_MAINTENANCE"
        visibleModules={ALL_ADMIN_MODULES}
        onSelectModule={vi.fn()}
      >
        <div />
      </AdminWorkspaceLayout>
    );
    expect(screen.getByRole('button', { name: 'Datos y recuperación' })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('switches sections from the compact mobile selector and prefetches on hover/focus', () => {
    const onSelectModule = vi.fn();
    const onPrefetchModule = vi.fn();
    render(
      <AdminWorkspaceLayout
        currentModule="ANALYTICS"
        visibleModules={ALL_ADMIN_MODULES}
        onSelectModule={onSelectModule}
        onPrefetchModule={onPrefetchModule}
      >
        <div />
      </AdminWorkspaceLayout>
    );

    fireEvent.pointerEnter(screen.getByRole('button', { name: 'Auditoría clínica' }));
    expect(onPrefetchModule).toHaveBeenCalledWith('AUDIT');

    const select = screen.getByRole('combobox', { name: 'Sección de administración' });
    fireEvent.change(select, { target: { value: 'CONFIGURATION' } });
    expect(onSelectModule).toHaveBeenCalledWith('CONFIGURATION');
  });
});
