// @vitest-environment jsdom
import React, { ComponentProps } from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { AppRouter } from '@/app-shell/routing/AppRouter';
import { useAppState } from '@/hooks/useAppState';

const lazyRouteState = vi.hoisted(() => ({
  suspendedViews: new Set<string>(),
  censusProps: null as Record<string, unknown> | null,
  pendingViewChunk: new Promise<void>(() => {
    // Intentionally unresolved: lets tests assert the Suspense fallback state.
  }),
}));

vi.mock('@/app-shell/routing/LazyViews', () => ({
  AnalyticsView: ({ onOpenCensusDate }: { onOpenCensusDate?: (date: string) => void }) => (
    <div data-testid="analytics-view" data-has-open-date={Boolean(onOpenCensusDate)} />
  ),
  CensusView: (props: Record<string, unknown>) => {
    lazyRouteState.censusProps = props;
    return (
      <div
        data-testid="census-view"
        data-props={JSON.stringify(props)}
        data-has-medical-handoff={String(props.canOpenMedicalHandoffSpreadsheet === true)}
      />
    );
  },
  CudyrView: ({
    readOnly,
    ui,
  }: {
    readOnly: boolean;
    ui: { setCurrentModule: (module: 'CENSUS') => void };
  }) => (
    <div data-testid="cudyr-view" data-read-only={String(readOnly)}>
      <button type="button" onClick={() => ui.setCurrentModule('CENSUS')}>
        Volver al censo
      </button>
    </div>
  ),
  HandoffView: ({ readOnly }: { readOnly: boolean }) => {
    if (lazyRouteState.suspendedViews.has('handoff-nursing')) {
      throw lazyRouteState.pendingViewChunk;
    }

    return <div data-testid="handoff-nursing" data-read-only={String(readOnly)} />;
  },
  AdminWorkspaceLayout: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="admin-workspace-layout">{children}</div>
  ),
  AuditView: () => <div data-testid="audit-view" />,
  ConfigurationView: () => <div data-testid="configuration-view" />,
  DataView: ({ initialTabId }: { initialTabId?: string }) => (
    <div data-testid="data-view" data-initial-tab={initialTabId ?? ''} />
  ),
  SystemDiagnosticsView: ({ initialTabId }: { initialTabId?: string }) => (
    <div data-testid="system-diagnostics-view" data-initial-tab={initialTabId ?? ''} />
  ),
  RoleManagementView: () => <div data-testid="role-management-view" />,
  ReminderAdminView: () => <div data-testid="reminder-admin-view" />,
  AuditDocumentsView: () => <div data-testid="audit-documents-view" />,
  AdmissionAuditView: () => <div data-testid="admission-audit-view" />,
}));

type AppRouterProps = ComponentProps<typeof AppRouter>;

const createProps = (overrides: Partial<AppRouterProps> = {}): AppRouterProps => ({
  ui: {
    currentModule: 'CENSUS',
    setCurrentModule: vi.fn(),
  } as unknown as AppRouterProps['ui'],
  shell: {
    selectedDay: 22,
    selectedMonth: 3,
    currentDateString: '2026-04-22',
    role: 'admin',
    onOpenCensusDate: vi.fn(),
  },
  ...overrides,
});

const AppShellWithRouter = () => {
  const shell = createProps().shell;
  const ui = useAppState({ date: shell.currentDateString });
  return <AppRouter ui={ui} shell={shell} />;
};

describe('AppRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    lazyRouteState.suspendedViews.clear();
    lazyRouteState.censusProps = null;
  });

  it('renders census with the expected access props for an admin', () => {
    const routerProps = createProps();
    render(<AppRouter {...routerProps} />);

    const censusView = screen.getByTestId('census-view');
    const props = JSON.parse(censusView.getAttribute('data-props') ?? '{}');

    expect(censusView).toHaveAttribute('data-has-medical-handoff', 'true');
    expect(lazyRouteState.censusProps?.canOpenMedicalHandoffSpreadsheet).toBe(true);
    expect(routerProps.ui.setCurrentModule).not.toHaveBeenCalled();
    expect(props).toEqual(
      expect.objectContaining({
        selectedDay: 22,
        selectedMonth: 3,
        currentDateString: '2026-04-22',
        readOnly: false,
        accessProfile: 'default',
      })
    );
  });

  it('renders nursing handoff with readOnly derived from real module edit policy', () => {
    render(
      <AppRouter
        {...createProps({
          ui: { currentModule: 'NURSING_HANDOFF' } as AppRouterProps['ui'],
          shell: { ...createProps().shell, role: 'doctor_urgency' },
        })}
      />
    );

    expect(screen.getByTestId('handoff-nursing')).toHaveAttribute('data-read-only', 'true');
  });

  it('omits the medical handoff shortcut for roles without MEDICAL_HANDOFF and derives specialist profile for doctor_specialist', () => {
    const { rerender } = render(
      <AppRouter
        {...createProps({
          shell: { ...createProps().shell, role: 'viewer' },
        })}
      />
    );

    expect(screen.getByTestId('census-view')).toHaveAttribute('data-has-medical-handoff', 'false');

    rerender(
      <AppRouter
        {...createProps({
          shell: { ...createProps().shell, role: 'doctor_specialist' },
        })}
      />
    );

    const censusView = screen.getByTestId('census-view');
    const props = JSON.parse(censusView.getAttribute('data-props') ?? '{}');
    expect(censusView).toHaveAttribute('data-has-medical-handoff', 'true');
    expect(props.accessProfile).toBe('specialist');
  });

  it('renders a protected admin module when the role has access', () => {
    render(
      <AppRouter
        {...createProps({
          ui: { currentModule: 'DIAGNOSTICS' } as AppRouterProps['ui'],
          shell: { ...createProps().shell, role: 'admin' },
        })}
      />
    );

    expect(screen.getByTestId('admin-workspace-layout')).toBeInTheDocument();
    expect(screen.getByTestId('system-diagnostics-view')).toBeInTheDocument();
  });

  it('hides a protected admin module when the role is denied by policy', () => {
    render(
      <AppRouter
        {...createProps({
          ui: { currentModule: 'DIAGNOSTICS' } as AppRouterProps['ui'],
          shell: { ...createProps().shell, role: 'nurse_hospital' },
        })}
      />
    );

    expect(screen.queryByTestId('system-diagnostics-view')).not.toBeInTheDocument();
  });

  it('shows only the real ViewLoader while handoff chunks are loading', () => {
    lazyRouteState.suspendedViews.add('handoff-nursing');

    render(
      <AppRouter
        {...createProps({
          ui: { currentModule: 'NURSING_HANDOFF' } as AppRouterProps['ui'],
        })}
      />
    );

    expect(screen.getByText('Cargando...')).toBeInTheDocument();
    expect(screen.queryByTestId('handoff-nursing')).not.toBeInTheDocument();
  });

  it('renders no screen for the MEDICAL_HANDOFF permission, which only shows the Excel button', () => {
    render(
      <AppRouter
        {...createProps({
          ui: { currentModule: 'MEDICAL_HANDOFF' } as AppRouterProps['ui'],
        })}
      />
    );

    expect(screen.queryByTestId('handoff-nursing')).not.toBeInTheDocument();
    expect(screen.queryByTestId('census-view')).not.toBeInTheDocument();
  });

  it('returns from CUDYR to the census of the selected day, and a reload stays in the census', () => {
    window.history.replaceState(null, '', '/cudyr?date=2026-04-22');
    const firstLoad = render(<AppShellWithRouter />);
    expect(screen.getByTestId('cudyr-view')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Volver al censo' }));
    expect(screen.getByTestId('census-view')).toBeInTheDocument();
    expect(screen.queryByTestId('cudyr-view')).not.toBeInTheDocument();
    expect(`${window.location.pathname}${window.location.search}`).toBe('/census?date=2026-04-22');

    firstLoad.unmount();
    render(<AppShellWithRouter />);
    expect(screen.getByTestId('census-view')).toBeInTheDocument();
    window.history.replaceState(null, '', '/');
  });
});
