// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContextType } from '@/context/AuthContext';
import type { FirestoreSyncState } from '@/services/repositories/repositoryConfig';
import type { AuthSessionState } from '@/types/authSessionTypes';
import type { AuthUser } from '@/types/authRoleTypes';

const {
  mockUseAppState,
  mockUseCensusEmail,
  mockUseDailyRecord,
  mockUseExistingDaysQuery,
  mockUseFileOperations,
  mockResolveShiftNurseSignature,
} = vi.hoisted(() => ({
  mockUseAppState: vi.fn(),
  mockUseCensusEmail: vi.fn(),
  mockUseDailyRecord: vi.fn(),
  mockUseExistingDaysQuery: vi.fn(),
  mockUseFileOperations: vi.fn(),
  mockResolveShiftNurseSignature: vi.fn(),
}));

vi.mock('@/hooks/useAppState', () => ({
  useAppState: () => mockUseAppState(),
}));

vi.mock('@/app-shell/runtime/useDeferredCensusEmail', () => ({
  useDeferredCensusEmail: (...args: unknown[]) => ({
    censusEmail: mockUseCensusEmail(...args),
    censusEmailBridge: null,
  }),
}));

vi.mock('@/hooks/useDailyRecord', () => ({
  useDailyRecord: (...args: unknown[]) => mockUseDailyRecord(...args),
}));

vi.mock('@/hooks/useExistingDaysQuery', () => ({
  useExistingDaysQuery: (...args: unknown[]) => mockUseExistingDaysQuery(...args),
}));

vi.mock('@/hooks/useFileOperations', () => ({
  useFileOperations: (...args: unknown[]) => mockUseFileOperations(...args),
}));

vi.mock('@/services/staff/dailyRecordStaffing', () => ({
  resolveShiftNurseSignature: (...args: unknown[]) => mockResolveShiftNurseSignature(...args),
}));

// Provider-dependent; the runtime builds it inside UI + audit providers. Stub it so
// the hook can render without those providers in this unit test.
vi.mock('@/hooks/useStaleDayEditGuard', () => ({
  useStaleDayEditGuard: () => async () => true,
}));

import { useAuthenticatedAppRuntime } from '@/app-shell/runtime/useAuthenticatedAppRuntime';

const createAuthorizedUser = (): AuthUser => ({
  uid: 'user-1',
  email: 'admin@hospital.cl',
  displayName: 'Admin User',
  role: 'admin',
});

const createAuthState = (overrides: Partial<AuthContextType> = {}): AuthContextType => {
  const authorizedUser = createAuthorizedUser();
  const sessionState: AuthSessionState = { status: 'authorized', user: authorizedUser };
  const remoteSyncState: FirestoreSyncState = { mode: 'enabled', reason: 'ready' };

  return {
    sessionState,
    authRuntime: {} as never,
    currentUser: authorizedUser,
    authorizedUser,
    role: 'admin',
    isLoading: false,
    isAuthenticated: true,
    isAuthorizedSession: true,
    isAnonymousSignature: false,
    isUnauthorized: false,
    isEditor: true,
    isViewer: false,
    isFirebaseConnected: true,
    remoteSyncStatus: 'ready',
    remoteSyncState,
    signOut: vi.fn(),
    ...overrides,
  };
};

const createDateNavigation = (overrides: Record<string, unknown> = {}) => ({
  selectedYear: 2026,
  setSelectedYear: vi.fn(),
  selectedMonth: 2,
  setSelectedMonth: vi.fn(),
  selectedDay: 27,
  setSelectedDay: vi.fn(),
  daysInMonth: 31,
  currentDateString: '2026-03-27',
  navigateDays: vi.fn(),
  ...overrides,
});

describe('useAuthenticatedAppRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-27T18:00:00Z'));

    mockUseDailyRecord.mockReturnValue({
      record: { date: '2026-03-27', beds: {} },
      refresh: vi.fn(),
    });
    mockUseExistingDaysQuery.mockReturnValue({ data: [1, 4, 8] });
    mockResolveShiftNurseSignature.mockReturnValue('Night Nurse');
    mockUseCensusEmail.mockReturnValue({ sendEmail: vi.fn(), status: 'idle' });
    mockUseFileOperations.mockReturnValue({ handleExportJSON: vi.fn() });
    mockUseAppState.mockReturnValue({ currentModule: 'CENSUS' });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('builds the authenticated runtime and preserves the current wiring inputs', () => {
    const auth = createAuthState();
    const dateNav = createDateNavigation();

    const { result } = renderHook(() => useAuthenticatedAppRuntime({ auth, dateNav }));

    expect(mockUseDailyRecord).toHaveBeenCalledWith('2026-03-27', 'ready', expect.any(Function));
    expect(mockUseExistingDaysQuery).toHaveBeenCalledWith(2026, 2, { enabled: true });
    expect(mockResolveShiftNurseSignature).toHaveBeenCalledWith(
      mockUseDailyRecord.mock.results[0]?.value.record,
      'night'
    );
    expect(mockUseCensusEmail).toHaveBeenCalledWith({
      record: mockUseDailyRecord.mock.results[0]?.value.record,
      currentDateString: '2026-03-27',
      nurseSignature: 'Night Nurse',
      selectedYear: 2026,
      selectedMonth: 2,
      selectedDay: 27,
      user: auth.currentUser,
      role: auth.role,
      enabled: true,
    });
    expect(mockUseFileOperations).toHaveBeenCalledWith(
      mockUseDailyRecord.mock.results[0]?.value.record,
      mockUseDailyRecord.mock.results[0]?.value.refresh
    );
    const { censusContextValue, dailyRecordHook, ui } = result.current;
    expect(dailyRecordHook).toBe(mockUseDailyRecord.mock.results[0].value);
    expect(ui).toBe(mockUseAppState.mock.results[0].value);
    expect(censusContextValue).not.toHaveProperty('dailyRecord');
    expect(censusContextValue.fileOps).toBe(mockUseFileOperations.mock.results[0].value);
    expect(censusContextValue.censusEmail).toBe(mockUseCensusEmail.mock.results[0].value);
    expect(censusContextValue.nurseSignature).toBe('Night Nurse');
    expect(censusContextValue.dateNav.existingDaysInMonth).toEqual([1, 4, 8]);
    expect(censusContextValue.dateNav.clinicalToday).toBe('2026-03-27');
    censusContextValue.dateNav.goToClinicalToday();
    expect(dateNav.setSelectedYear).toHaveBeenCalledWith(2026);
    expect(dateNav.setSelectedMonth).toHaveBeenCalledWith(2);
    expect(dateNav.setSelectedDay).toHaveBeenCalledWith(27);
  });

  it('defaults existing days to an empty list when the query has not resolved yet', () => {
    mockUseExistingDaysQuery.mockReturnValue({ data: undefined });

    const { result } = renderHook(() =>
      useAuthenticatedAppRuntime({
        auth: createAuthState(),
        dateNav: createDateNavigation(),
      })
    );

    expect(result.current.censusContextValue.dateNav.existingDaysInMonth).toEqual([]);
  });

  it('disables census-only runtime extras outside the census module', () => {
    mockUseAppState.mockReturnValue({ currentModule: 'NURSING_HANDOFF' });

    renderHook(() =>
      useAuthenticatedAppRuntime({
        auth: createAuthState(),
        dateNav: createDateNavigation(),
      })
    );

    expect(mockUseExistingDaysQuery).toHaveBeenCalledWith(2026, 2, { enabled: false });
    expect(mockUseCensusEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        enabled: false,
      })
    );
  });

  it('keeps censusContextValue reference-stable across bed edits in useDailyRecord', () => {
    const auth = createAuthState();
    const dateNav = createDateNavigation();
    const stableFileOps = { handleExportJSON: vi.fn() };
    const stableCensusEmail = { sendEmail: vi.fn(), status: 'idle' };
    const stableUi = { currentModule: 'CENSUS' };
    const stableExistingDays = { data: [1, 4, 8] };
    mockUseFileOperations.mockReturnValue(stableFileOps);
    mockUseCensusEmail.mockReturnValue(stableCensusEmail);
    mockUseAppState.mockReturnValue(stableUi);
    mockUseExistingDaysQuery.mockReturnValue(stableExistingDays);

    mockUseDailyRecord.mockReturnValue({
      record: { date: '2026-03-27', beds: { R1: { patientName: 'Paciente A' } } },
      refresh: vi.fn(),
    });

    const { result, rerender } = renderHook(() => useAuthenticatedAppRuntime({ auth, dateNav }));
    const initialContextValue = result.current.censusContextValue;

    // Simulate a bed edit emitting a fresh dailyRecord object with unchanged shell metadata.
    mockUseDailyRecord.mockReturnValue({
      record: { date: '2026-03-27', beds: { R1: { patientName: 'Paciente A Editado' } } },
      refresh: vi.fn(),
    });
    rerender();

    expect(result.current.censusContextValue).toBe(initialContextValue);
  });

  it('exposes the latest navigation and recipients together when the month changes', () => {
    const auth = createAuthState();
    const { result, rerender } = renderHook(
      (month: number) =>
        useAuthenticatedAppRuntime({
          auth,
          dateNav: createDateNavigation({ selectedMonth: month }),
        }),
      { initialProps: 2 }
    );
    const email = { sendEmail: vi.fn(), status: 'idle' };
    mockUseCensusEmail.mockReturnValue(email);
    mockUseExistingDaysQuery.mockReturnValue({ data: [3, 9] });
    rerender(3);
    const { dateNav, censusEmail } = result.current.censusContextValue;
    expect(dateNav.selectedMonth).toBe(3);
    expect(dateNav.existingDaysInMonth).toEqual([3, 9]);
    expect(censusEmail).toBe(email);
  });
});
