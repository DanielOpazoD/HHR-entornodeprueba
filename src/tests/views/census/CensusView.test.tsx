// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render as rtlRender, screen, act } from '@testing-library/react';
import React from 'react';
import { QueryClient } from '@tanstack/react-query';
import type { DailyRecordContextType } from '@/context/dailyRecordContextContracts';
import {
  createAuthWrapper,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';

vi.unmock('@/context/AuthContext');

const ui = createCensusTestUIValue();
let auth = createTestAuthValue();
// The view model is stubbed below, so the day itself only supplies its sync state.
let dailyRecord = createCensusTestDailyRecordValue();
const setDailyRecordSync = (
  sync: Pick<DailyRecordContextType, 'bootstrapPhase'> &
    Partial<Pick<DailyRecordContextType, 'syncStatus' | 'lastSyncTime'>>
) => {
  dailyRecord = createCensusTestDailyRecordValue({ overrides: sync });
};
const render = (element: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = createAuthWrapper(
    () => auth,
    ({ children }) => (
      <CensusTestHarness queryClient={client} ui={ui} dailyRecord={dailyRecord}>
        {children}
      </CensusTestHarness>
    )
  );
  return rtlRender(element, { wrapper });
};
import { CensusView } from '@/features/census/components/CensusView';
import { useCensusViewModel } from '@/features/census/hooks/useCensusViewModel';
import { BedType } from '@/types/domain/beds';
import type { BedDefinition } from '@/types/domain/beds';

vi.mock('@/features/census/hooks/useCensusViewModel', () => ({
  useCensusViewModel: vi.fn(),
}));

vi.mock('@/components/ui/ViewLoader', () => ({
  ViewLoader: () => <div data-testid="view-loader">View Loader</div>,
}));

vi.mock('@/components/shared/SectionErrorBoundary', () => ({
  SectionErrorBoundary: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('@/features/census/components/EmptyDayPrompt', () => ({
  EmptyDayPrompt: () => <div data-testid="empty-day-prompt">Empty Day Prompt</div>,
}));

vi.mock('@/features/census/components/CensusRegisterContent', () => ({
  CensusRegisterContent: ({
    readOnly,
  }: {
    readOnly: boolean;
    visibleBeds: Array<{ id: string }>;
  }) => (
    <div data-testid="census-register-content">
      <div data-testid="census-staff-header">Census Staff Header</div>
      <div data-testid="census-table">Census Table</div>
      <div data-testid="discharges-section">Discharges Section</div>
      <div data-testid="transfers-section">Transfers Section</div>
      <div data-testid="cma-section">CMA Section</div>
      {!readOnly && <div data-testid="census-modals">Census Modals</div>}
    </div>
  ),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2025-01-01T18:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('CensusView', () => {
  const defaultProps = {
    selectedDay: 1,
    selectedMonth: 0,
    currentDateString: '2025-01-01',
  };

  type CensusViewModel = ReturnType<typeof useCensusViewModel>;
  const baseViewModel = {
    beds: null,
    copySource: { status: 'missing' as const },
    createDay: vi.fn(),
    stats: null,
    marginStyle: {},
    visibleBeds: [],
  } as unknown as CensusViewModel;

  const buildViewModel = (overrides: Partial<CensusViewModel> = {}): CensusViewModel => ({
    ...baseViewModel,
    ...overrides,
  });
  const buildVisibleBed = (id: string): BedDefinition => ({
    id,
    name: id,
    type: BedType.MEDIA,
    isCuna: false,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    const user = createTestAuthUser({ uid: 'user-1' });
    auth = createTestAuthValue({
      sessionState: { status: 'authorized', user },
      currentUser: user,
      authorizedUser: user,
      isLoading: false,
      isAuthenticated: true,
      isFirebaseConnected: true,
      remoteSyncStatus: 'ready',
    });
    setDailyRecordSync({
      bootstrapPhase: 'confirmed_empty',
      syncStatus: 'idle',
      lastSyncTime: null,
    });
    vi.mocked(useCensusViewModel).mockReturnValue(buildViewModel());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['2025-01-01', '2025-01-02'])(
    'shows a confirmed empty date %s without an artificial grace delay',
    async currentDateString => {
      vi.useFakeTimers();
      vi.mocked(useCensusViewModel).mockReturnValue(buildViewModel({ beds: null }));
      render(<CensusView {...defaultProps} currentDateString={currentDateString} />);
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByTestId('empty-day-prompt')).toBeInTheDocument();
      expect(screen.queryByTestId('view-loader')).not.toBeInTheDocument();
    }
  );

  it('keeps waiting silently while remote sync is still bootstrapping for an authenticated session', async () => {
    vi.useFakeTimers();
    const user = createTestAuthUser({ uid: 'user-1' });
    auth = createTestAuthValue({
      sessionState: { status: 'authorized', user },
      currentUser: user,
      authorizedUser: user,
      isLoading: false,
      isAuthenticated: true,
      isFirebaseConnected: false,
      remoteSyncStatus: 'bootstrapping',
    });
    setDailyRecordSync({
      bootstrapPhase: 'remote_record_bootstrapping',
      syncStatus: 'idle',
      lastSyncTime: null,
    });
    vi.mocked(useCensusViewModel).mockReturnValue(buildViewModel({ beds: null }));

    render(<CensusView {...defaultProps} currentDateString="2025-01-02" />);

    expect(screen.queryByTestId('census-operational-state-banner')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.queryByTestId('empty-day-prompt')).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('never treats elapsed grace time as an empty day and shows arriving records immediately', async () => {
    vi.useFakeTimers();
    setDailyRecordSync({ bootstrapPhase: 'remote_record_bootstrapping', syncStatus: 'idle' });
    vi.mocked(useCensusViewModel).mockReturnValue(buildViewModel({ beds: null }));
    const { rerender } = render(<CensusView {...defaultProps} currentDateString="2025-01-02" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(screen.queryByTestId('empty-day-prompt')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    rerender(<CensusView {...defaultProps} currentDateString="2025-01-03" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    rerender(<CensusView {...defaultProps} currentDateString="2025-01-02" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.queryByTestId('empty-day-prompt')).not.toBeInTheDocument();
    vi.mocked(useCensusViewModel).mockReturnValue(buildViewModel({ beds: {} }));
    setDailyRecordSync({ bootstrapPhase: 'record_ready', syncStatus: 'idle' });
    rerender(<CensusView {...defaultProps} currentDateString="2025-01-02" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(screen.getByTestId('census-table')).toBeInTheDocument();
    expect(screen.queryByTestId('empty-day-prompt')).not.toBeInTheDocument();
  });

  it('keeps checking an unread day while a save of another day stays refused', async () => {
    vi.useFakeTimers();
    setDailyRecordSync({ bootstrapPhase: 'remote_record_bootstrapping', syncStatus: 'error' });
    vi.mocked(useCensusViewModel).mockReturnValue(buildViewModel({ beds: null }));
    render(<CensusView {...defaultProps} currentDateString="2025-01-02" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Cargando')).toBeInTheDocument();
  });

  it('reports a failed read of this day at once', () => {
    setDailyRecordSync({ bootstrapPhase: 'remote_record_timeout', syncStatus: 'idle' });
    vi.mocked(useCensusViewModel).mockReturnValue(buildViewModel({ beds: null }));
    render(<CensusView {...defaultProps} currentDateString="2025-01-02" />);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'No se pudo comprobar si existe un censo para esta fecha.'
    );
    expect(screen.queryByTestId('empty-day-prompt')).not.toBeInTheDocument();
  });

  it('does not offer creation when only an empty local cache is available', async () => {
    vi.useFakeTimers();
    setDailyRecordSync({ bootstrapPhase: 'local_only', syncStatus: 'idle' });
    vi.mocked(useCensusViewModel).mockReturnValue(buildViewModel({ beds: null }));
    render(<CensusView {...defaultProps} currentDateString="2025-01-02" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(799);
    });
    expect(screen.queryByTestId('empty-day-prompt')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.queryByTestId('empty-day-prompt')).not.toBeInTheDocument();
    expect(screen.getByText('Cargando')).toBeInTheDocument();
  });

  it('renders main census sections when record is present', async () => {
    vi.mocked(useCensusViewModel).mockReturnValue(
      buildViewModel({
        beds: {},
        visibleBeds: [buildVisibleBed('H1C1')],
      })
    );

    render(<CensusView {...defaultProps} />);

    expect(await screen.findByTestId('census-staff-header')).toBeInTheDocument();
    expect(await screen.findByTestId('census-table')).toBeInTheDocument();
    expect(await screen.findByTestId('discharges-section')).toBeInTheDocument();
    expect(await screen.findByTestId('transfers-section')).toBeInTheDocument();
    expect(await screen.findByTestId('cma-section')).toBeInTheDocument();
  });

  it('renders the census table immediately when record data is already present', () => {
    vi.mocked(useCensusViewModel).mockReturnValue(
      buildViewModel({
        beds: {},
        visibleBeds: [buildVisibleBed('H1C1')],
      })
    );

    render(<CensusView {...defaultProps} />);

    expect(screen.queryByTestId('view-loader')).not.toBeInTheDocument();
    expect(screen.getByTestId('census-table')).toBeInTheDocument();
  });

  it('renders CensusModals when not in readOnly mode', async () => {
    vi.mocked(useCensusViewModel).mockReturnValue(
      buildViewModel({
        beds: {},
      })
    );

    render(<CensusView {...defaultProps} readOnly={false} />);

    expect(await screen.findByTestId('census-modals')).toBeInTheDocument();
  });

  it('hides CensusModals in readOnly mode', () => {
    vi.mocked(useCensusViewModel).mockReturnValue(
      buildViewModel({
        beds: {},
      })
    );

    render(<CensusView {...defaultProps} readOnly={true} />);

    expect(screen.queryByTestId('census-modals')).not.toBeInTheDocument();
  });
});
