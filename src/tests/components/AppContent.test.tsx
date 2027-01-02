// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { screen, act } from '@testing-library/react';
import {
  createShellAuthMock,
  createShellCensusContextMock,
  createShellDateNavMock,
  createShellExportManagerMock,
  createShellUiMock,
  flushLazyBypassComponents,
} from './appContentTestUtils';

vi.mock('@/components/ui/lazyWithRetry', async () => {
  const { createLazyWithRetryBypass } = await import('./appContentTestUtils');
  return createLazyWithRetryBypass();
});

import React from 'react';
import { AppContent } from '@/components/layout/AppContent';
import { CensusProvider } from '@/context/CensusContext';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { UIContext } from '@/context/UIContext';
import { useExportManager } from '@/hooks/useExportManager';
import { createAuthRender } from '@/tests/support/authTestContext';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';
import { createTestUIValue } from '@/tests/support/uiTestContext';

export const mockDateStrip = vi.fn();
export const mockNavbar = vi.fn();

vi.mock('@/components/layout/Navbar', () => ({
  Navbar: (props: unknown) => {
    mockNavbar(props);
    return <div data-testid="navbar">Navbar</div>;
  },
}));

vi.mock('@/components/layout/DateStrip', () => ({
  DateStrip: (props: unknown) => {
    mockDateStrip(props);
    return <div data-testid="datestrip">DateStrip</div>;
  },
}));

vi.unmock('@/context/AuthContext');

let auth = createShellAuthMock();
const shellCensusContext = createShellCensusContextMock({
  dateNav: createShellDateNavMock({
    currentDateString: '2024-01-01',
    selectedYear: 2024,
    selectedMonth: 1,
    selectedDay: 1,
    existingDaysInMonth: [],
  }),
});
const shellDailyRecord = createCensusTestDailyRecordValue({ record: null });
const shellUiValue = createTestUIValue();

const AppContentTestWrapper = ({ children }: { children: React.ReactNode }) => (
  <UIContext.Provider value={shellUiValue}>
    <CensusProvider value={shellCensusContext}>
      <DailyRecordProvider value={shellDailyRecord}>{children}</DailyRecordProvider>
    </CensusProvider>
  </UIContext.Provider>
);

const render = createAuthRender(() => auth, AppContentTestWrapper);

vi.mock('@/hooks/useExportManager', () => ({
  useExportManager: vi.fn(),
}));

beforeAll(flushLazyBypassComponents);

describe('AppContent', () => {
  const mockUI = createShellUiMock();
  const mockAuth = createShellAuthMock({
    currentUser: {
      uid: 'synthetic-uid',
      email: 'test@test.com',
      displayName: 'Test Admin',
      role: 'admin',
    },
  });

  beforeEach(() => {
    vi.clearAllMocks();
    auth = mockAuth;
    vi.mocked(useExportManager).mockReturnValue(createShellExportManagerMock());
  });

  it('renders basic layout in normal mode', () => {
    render(
      <AppContent
        ui={mockUI}
        renderBookmarkBar={() => <div data-testid="bookmark-bar">BookmarkBar</div>}
        renderModuleRouter={() => <div data-testid="app-router">AppRouter</div>}
      />
    );

    expect(screen.getByTestId('navbar')).toBeInTheDocument();
    expect(screen.getByTestId('datestrip')).toBeInTheDocument();
    expect(screen.getByTestId('bookmark-bar')).toBeInTheDocument();
    expect(screen.getByTestId('app-router')).toBeInTheDocument();
    expect(screen.queryByTestId('storage-badge')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reminder-modal')).not.toBeInTheDocument();
  });

  it('hides DateStrip in the standalone statistics module', () => {
    render(<AppContent ui={{ ...mockUI, currentModule: 'ANALYTICS' }} />);
    expect(screen.queryByTestId('datestrip')).not.toBeInTheDocument();
  });

  it('hides BookmarkBar for non-privileged roles', () => {
    auth = createShellAuthMock({ role: 'doctor_urgency' });
    render(
      <AppContent
        ui={mockUI}
        renderBookmarkBar={() => <div data-testid="bookmark-bar">BookmarkBar</div>}
      />
    );
    expect(screen.queryByTestId('bookmark-bar')).not.toBeInTheDocument();
  });

  it('hides BookmarkBar when disabled in UI state', () => {
    render(
      <AppContent
        ui={{ ...mockUI, showBookmarksBar: false }}
        renderBookmarkBar={() => <div data-testid="bookmark-bar">BookmarkBar</div>}
      />
    );
    expect(screen.queryByTestId('bookmark-bar')).not.toBeInTheDocument();
  });

  it('passes specialist census accessProfile to DateStrip', () => {
    auth = createShellAuthMock({ role: 'doctor_specialist' });

    render(<AppContent ui={{ ...mockUI, currentModule: 'CENSUS' }} />);

    expect(mockDateStrip).toHaveBeenCalledWith(
      expect.objectContaining({
        accessProfile: 'specialist',
      })
    );
  });

  it('sanitizes invalid persisted modules for doctor_specialist', () => {
    auth = createShellAuthMock({ role: 'doctor_specialist' });

    render(<AppContent ui={{ ...mockUI, currentModule: 'AUDIT' }} />);

    expect(mockUI.setCurrentModule).toHaveBeenCalledWith('CENSUS');
  });

  it('hides DateStrip for non-clinical modules', () => {
    render(<AppContent ui={{ ...mockUI, currentModule: 'DIAGNOSTICS' }} />);
    expect(screen.queryByTestId('datestrip')).not.toBeInTheDocument();
  });

  it('responds to navigate-module window event', () => {
    render(<AppContent ui={mockUI} />);

    act(() => {
      window.dispatchEvent(new CustomEvent('navigate-module', { detail: 'CUDYR' }));
    });

    expect(mockUI.setCurrentModule).toHaveBeenCalledWith('CUDYR');
  });

  it('responds to set-shift window event', () => {
    render(<AppContent ui={mockUI} />);

    act(() => {
      window.dispatchEvent(new CustomEvent('set-shift', { detail: 'night' }));
    });

    expect(mockUI.setSelectedShift).toHaveBeenCalledWith('night');
  });

  it('handles DateStrip clinical actions correctly', () => {
    vi.mocked(useExportManager).mockReturnValue(createShellExportManagerMock());

    const { unmount } = render(<AppContent ui={{ ...mockUI, currentModule: 'CENSUS' }} />);
    expect(mockDateStrip).toHaveBeenLastCalledWith(
      expect.objectContaining({
        onExportExcel: expect.any(Function),
        onConfigureEmail: expect.any(Function),
      })
    );
    unmount();

    render(<AppContent ui={{ ...mockUI, currentModule: 'CUDYR' }} />);
    expect(mockDateStrip).toHaveBeenLastCalledWith(
      expect.objectContaining({
        onExportExcel: undefined,
        onConfigureEmail: undefined,
      })
    );
  });

  it('shows and hides global modals/panels based on UI state', async () => {
    const { rerender } = render(<AppContent ui={mockUI} />);
    await act(flushLazyBypassComponents);
    rerender(<AppContent ui={mockUI} />);
    await act(flushLazyBypassComponents);
    rerender(<AppContent ui={mockUI} />);

    expect(screen.queryByTestId('reminder-modal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('storage-badge')).not.toBeInTheDocument();
  });
});
