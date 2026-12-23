// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { BootstrapRouteChrome } from '@/app-shell/bootstrap/BootstrapCensusChrome';
import { resolveOpeningCensusDay } from '@/app-shell/bootstrap/openingCensusDay';
import { signOut as mockedAuthSessionSignOut } from '@/services/auth/authSession';
import { clearSessionScopedClientState } from '@/services/session/sessionScopedStorageService';

const mockNavbar = vi.fn();
const mockDateStrip = vi.fn();

vi.mock('@/context/AuthContext', async importOriginal => {
  const actual = await importOriginal<typeof import('@/context/AuthContext')>();
  return {
    ...actual,
  };
});

vi.mock('@/components/layout/Navbar', () => ({
  Navbar: (props: Record<string, unknown>) => {
    mockNavbar(props);
    return <div data-testid="bootstrap-navbar">{String(props.currentModule)}</div>;
  },
}));

vi.mock('@/components/layout/DateStrip', () => ({
  DateStrip: (props: Record<string, unknown>) => {
    mockDateStrip(props);
    return <div data-testid="bootstrap-date-strip">{String(props.currentModule)}</div>;
  },
}));

vi.mock('@/components/ui/ViewLoader', () => ({
  ViewLoader: () => <div data-testid="view-loader">Loading</div>,
}));

vi.mock('@/services/session/sessionScopedStorageService', () => ({
  clearSessionScopedClientState: vi.fn(async (_reason: string, close?: () => Promise<void>) => {
    await close?.();
  }),
}));

describe('BootstrapRouteChrome', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.documentElement.className = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('renders census chrome and preserves the route date when bootstrapping census', () => {
    window.history.replaceState({}, '', '/census?date=2026-04-22');

    render(<BootstrapRouteChrome day={resolveOpeningCensusDay()} />);

    expect(screen.getByTestId('bootstrap-navbar')).toHaveTextContent('CENSUS');
    expect(screen.getByTestId('bootstrap-date-strip')).toHaveTextContent('CENSUS');
    expect(mockNavbar).toHaveBeenCalledWith(
      expect.objectContaining({
        currentModule: 'CENSUS',
        censusViewMode: 'REGISTER',
        hideRuntimeIndicators: true,
      })
    );
    expect(mockDateStrip).toHaveBeenCalledWith(
      expect.objectContaining({
        currentModule: 'CENSUS',
        selectedYear: 2026,
        selectedMonth: 3,
        selectedDay: 22,
        isLoading: true,
        // Same search control as the ready census bar, so the refresh keeps its geometry.
        onOpenPatientSearch: expect.any(Function),
        trailingActions: expect.anything(),
        clinicalToday: expect.any(String),
        goToClinicalToday: expect.any(Function),
      })
    );
    expect(mockDateStrip.mock.lastCall?.[0]).not.toHaveProperty('hideQuickActions');
    expect(screen.queryByTestId('census-operational-state-banner')).not.toBeInTheDocument();
    expect(screen.queryByTestId('view-loader')).not.toBeInTheDocument();
  });

  it.each(['/census', '/census?date=2027-00-01'])(
    'lands on the hospital day, not the device date, at %s',
    route => {
      // 22:30 on 31 December 2026 in Rapa Nui; mainland Chile and UTC already read 1 January 2027.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2027-01-01T03:30:00Z'));
      try {
        window.history.replaceState({}, '', route);
        render(<BootstrapRouteChrome day={resolveOpeningCensusDay()} />);
      } finally {
        vi.useRealTimers();
      }

      expect(mockDateStrip).toHaveBeenCalledWith(
        expect.objectContaining({
          selectedYear: 2026,
          selectedMonth: 11,
          selectedDay: 31,
          currentDateString: '2026-12-31',
          clinicalToday: '2026-12-31',
        })
      );
    }
  );

  // 07:30 on Friday 20 November 2026 in Rapa Nui: the night shift still works the 19th.
  const NIGHT_SHIFT_CLINICAL_DAY = '2026-11-19';
  it.each([
    ['/census', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=2024-02-29', '2024-02-29'],
    ['/census?date=2026-12-31', '2026-12-31'],
    ['/census?date=2026-11-20', '2026-11-20'],
    ['/census?date=2026-02-30', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=2025-02-29', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=2026-04-31', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=2026-00-10', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=2026-13-01', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=2026-11-00', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=0000-01-01', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=0050-01-01', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=2026-1-5', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=2026-11-006', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=texto', NIGHT_SHIFT_CLINICAL_DAY],
    ['/census?date=', NIGHT_SHIFT_CLINICAL_DAY],
  ])('the page opens %s on one day, shown by the header', (route, expectedDay) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T12:30:00Z'));
    let openingDay: string;
    try {
      window.history.replaceState({}, '', route);
      openingDay = resolveOpeningCensusDay();
      render(<BootstrapRouteChrome day={openingDay} />);
    } finally {
      vi.useRealTimers();
    }

    expect(openingDay).toBe(expectedDay);
    expect(mockDateStrip).toHaveBeenLastCalledWith(
      expect.objectContaining({ currentDateString: expectedDay })
    );
  });

  it('renders the nursing handoff chrome for nursing-handoff refreshes', () => {
    window.history.replaceState({}, '', '/nursing-handoff');

    render(<BootstrapRouteChrome day={resolveOpeningCensusDay()} />);

    expect(screen.getByTestId('bootstrap-navbar')).toHaveTextContent('NURSING_HANDOFF');
    expect(screen.getByTestId('bootstrap-date-strip')).toHaveTextContent('NURSING_HANDOFF');
    expect(mockNavbar).toHaveBeenCalledWith(
      expect.objectContaining({
        currentModule: 'NURSING_HANDOFF',
      })
    );
    expect(mockDateStrip).toHaveBeenCalledWith(
      expect.objectContaining({
        currentModule: 'NURSING_HANDOFF',
        onExportPDF: expect.any(Function),
      })
    );
    expect(screen.getByTestId('view-loader')).toBeInTheDocument();
  });

  it('performs a real manual logout from the bootstrap chrome navbar', async () => {
    window.history.replaceState({}, '', '/census');
    window.sessionStorage.setItem('hhr_logged_this_session', 'true');
    window.localStorage.setItem('firebase:authUser:demo-key', JSON.stringify({ uid: 'user-1' }));

    const replaceMock = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        ...originalLocation,
        pathname: '/census',
        search: '',
        hash: '',
        replace: replaceMock,
      },
    });

    try {
      render(<BootstrapRouteChrome day={resolveOpeningCensusDay()} />);

      const navbarProps = mockNavbar.mock.calls[0][0] as { onLogout: () => void };
      act(() => {
        navbarProps.onLogout();
      });

      // Immediate visual feedback while the sign-out settles.
      expect(screen.getByTestId('login-loading-shell')).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent('Cerrando sesión');

      await waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/'));
      expect(mockedAuthSessionSignOut).toHaveBeenCalled();
      expect(clearSessionScopedClientState).toHaveBeenCalledWith('manual', expect.any(Function));
      expect(window.sessionStorage.getItem('hhr_recent_manual_logout_v1')).not.toBeNull();
      expect(window.sessionStorage.getItem('hhr_logged_this_session')).toBeNull();
      expect(window.localStorage.getItem('firebase:authUser:demo-key')).toBeNull();
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('preserves the confirmed tab role from sessionStorage instead of flashing admin controls', () => {
    window.history.replaceState({}, '', '/census');
    const now = Date.now();
    window.sessionStorage.setItem(
      'firebase:authUser:demo-key',
      JSON.stringify({ uid: 'nurse-1', email: 'nurse@hospital.cl', displayName: 'Enfermería' })
    );
    window.sessionStorage.setItem(
      'hhr_confirmed_auth_role_v1',
      JSON.stringify({
        uid: 'nurse-1',
        email: 'nurse@hospital.cl',
        role: 'nurse_hospital',
        confirmedAt: now - 1_000,
        expiresAt: now + 60_000,
      })
    );

    render(<BootstrapRouteChrome day={resolveOpeningCensusDay()} />);

    expect(mockNavbar).toHaveBeenCalledWith(
      expect.objectContaining({
        userEmail: 'nurse@hospital.cl',
      })
    );
    expect(mockDateStrip).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'nurse_hospital',
      })
    );
  });

  it('defaults conservatively to viewer with no synthetic email when no confirmed role is stored', () => {
    window.history.replaceState({}, '', '/census');

    render(<BootstrapRouteChrome day={resolveOpeningCensusDay()} />);

    expect(mockNavbar).toHaveBeenCalledWith(
      expect.objectContaining({
        userEmail: null,
      })
    );
    expect(mockDateStrip).toHaveBeenCalledWith(
      expect.objectContaining({
        role: 'viewer',
      })
    );
  });
});
