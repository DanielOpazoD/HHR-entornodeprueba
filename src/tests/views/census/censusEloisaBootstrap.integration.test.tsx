// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CensusView } from '@/features/census/components/CensusView';
import {
  beginRayenFill,
  endRayenFill,
  getRayenFillAttemptId,
  resetRayenFillProgress,
} from '@/features/rayen-import/hooks/useRayenFillStatus';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

/**
 * Costura real del arranque desde Eloísa.
 *
 * Hasta aquí cada mitad se probaba con la otra sustituida: el prompt con un botón falso, el
 * botón de importación con un `autoStartRequestId` fijo. Ninguna prueba cruzaba el tramo que
 * falló en producción: EmptyDayPrompt → RayenDayBootstrapButton → estado de CensusView → cambio
 * de rama → CensusRegisterContent → CensusStaffHeader → RayenImportButton. Aquí ese tramo es
 * código real; sólo se sustituyen el modelo de pantalla, los contextos y la extensión.
 */

const CLINICAL_TODAY = '2026-09-10';

const mocks = vi.hoisted(() => ({
  screenModel: vi.fn(),
  dailyRecordData: vi.fn(),
  dailyRecordStatus: vi.fn(),
  triggerImport: vi.fn(),
  refreshHealth: vi.fn(),
  extensionHealth: vi.fn(),
  rayenImport: vi.fn(),
}));

vi.mock('@/features/census/hooks/useCensusViewScreenModel', () => ({
  useCensusViewScreenModel: () => mocks.screenModel(),
}));

vi.mock('@/context', () => ({
  useAuth: () => ({
    sessionState: { status: 'authorized', user: { uid: 'user-1' } },
    isAuthenticated: true,
    isFirebaseConnected: true,
    remoteSyncStatus: 'ready',
  }),
}));

vi.mock('@/context/UIContext', () => ({
  useNotification: () => ({ warning: vi.fn() }),
}));

vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordRecord: () => mocks.dailyRecordData()?.record ?? null,
  useDailyRecordStatus: () => mocks.dailyRecordStatus(),
  useDailyRecordBeds: () => ({}),
  useOptionalDailyRecordBeds: () => ({}),
  useDailyRecordStaff: () => ({
    nursesDayShift: [],
    nursesNightShift: [],
    tensDayShift: [],
    tensNightShift: [],
  }),
  useDailyRecordMovements: () => ({ discharges: [], transfers: [], cma: [] }),
}));

vi.mock('@/features/census/hooks/useCensusStaffActions', () => ({
  useCensusStaffActions: () => ({
    updateShiftStaff: vi.fn(),
    updateDetailedStaffing: vi.fn(),
  }),
}));

vi.mock('@/features/census/context/CensusMovementActionsContext', () => ({
  CensusMovementActionsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/context/StaffContext', () => ({
  useStaffContext: () => ({ nursesList: [], tensList: [] }),
}));

vi.mock('@/context/CensusContext', () => ({
  useCensusContext: () => ({
    dateNav: { clinicalToday: CLINICAL_TODAY, goToClinicalToday: () => {} },
  }),
}));

vi.mock('@/hooks/useClinicalToday', () => ({
  useClinicalToday: () => CLINICAL_TODAY,
}));

vi.mock('@/services/repositories/dailyRecordOperationalTelemetry', () => ({
  dailyRecordObservability: { recordEvent: vi.fn() },
}));

vi.mock('@/components/ui/ViewLoader', () => ({
  ViewLoader: () => <div data-testid="view-loader" />,
}));
vi.mock('@/components/shared/SectionErrorBoundary', () => ({
  SectionErrorBoundary: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/features/census/components/CensusActionsContext', () => ({
  CensusActionsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/features/census/components/CensusPrintHeader', () => ({
  CensusPrintHeader: () => null,
}));
vi.mock('@/features/census/components/CensusRegisterMainContent', () => ({
  CensusRegisterMainContent: () => <div data-testid="census-table" />,
}));
vi.mock('@/features/census/components/CensusRegisterSections', () => ({
  CensusRegisterSections: () => null,
}));
vi.mock('@/features/census/components/StaffSelector', () => ({
  StaffSelector: ({ role }: { role: 'nurse' | 'tens' }) => <div data-testid={`${role}-selector`} />,
}));
vi.mock('@/features/census/components/SummaryCard', () => ({
  CombinedSummaryCard: () => null,
}));

vi.mock('@/features/rayen-import/hooks/useRayenExtensionHealth', () => ({
  useRayenExtensionHealth: () => mocks.extensionHealth(),
}));
const rayenImportListeners = new Set<() => void>();
let rayenImportRevision = 0;
const notifyRayenImportUpdate = () => {
  rayenImportRevision += 1;
  rayenImportListeners.forEach(listener => listener());
};
const subscribeRayenImport = (listener: () => void) => {
  rayenImportListeners.add(listener);
  return () => rayenImportListeners.delete(listener);
};

vi.mock('@/features/rayen-import/hooks/useRayenImport', () => ({
  useRayenImport: () => {
    React.useSyncExternalStore(
      subscribeRayenImport,
      () => rayenImportRevision,
      () => rayenImportRevision
    );
    return mocks.rayenImport();
  },
}));

vi.mock('@/features/rayen-import/components/RayenImportPreviewModal', () => ({
  RayenImportPreviewModal: () => null,
}));

const readyHealth = {
  connection: 'ready',
  report: {
    version: 'test',
    protocolVersion: 5,
    checkedAt: '2026-09-10T17:00:00.000Z',
    capabilities: ['sync-preflight-verification'],
    syncPreflight: true,
    fichaMedico: { status: 'ready', message: 'Disponible.' },
    gestionCamas: { status: 'ready', message: 'Disponible.' },
  },
  message: 'Extensión Eloísa operativa.',
  canSync: true,
};

const importState = (overrides: Record<string, unknown> = {}) => ({
  mode: 'auto',
  policyStatus: 'ready',
  policyBlockReason: null,
  execution: null,
  diff: null,
  isPreviewOpen: false,
  result: null,
  error: null,
  staffingProposal: null,
  isStaffingProposalBusy: false,
  staffingProposalError: null,
  triggerImport: mocks.triggerImport,
  retryClinicalFill: vi.fn(),
  confirm: vi.fn(),
  cancel: vi.fn(),
  confirmStaffingProposal: vi.fn(),
  dismissStaffingProposal: vi.fn(),
  ...overrides,
});

/** Mutable census world: a blank census day that only exists after `createDay` resolves. */
const createCensusWorld = (date = CLINICAL_TODAY, previousRecordDate?: string) => {
  const world = { hasRecord: false, previousRecordDate, createDayCalls: [] as unknown[][] };
  const registerContentProps = {
    currentDateString: date,
    readOnly: false,
    beds: {},
    visibleBeds: [],
    marginStyle: {},
    stats: null,
    showBedManagerModal: false,
    onCloseBedManagerModal: vi.fn(),
  };
  mocks.screenModel.mockImplementation(() =>
    world.hasRecord
      ? {
          dayView: {
            kind: 'register',
            registerContentProps,
          },
        }
      : {
          dayView: {
            kind: 'confirmedEmpty',
            emptyDayPromptProps: {
              selectedDay: Number(date.slice(-2)),
              selectedMonth: 8,
              currentDateString: date,
              copySource: world.previousRecordDate
                ? { status: 'available', date: world.previousRecordDate }
                : { status: 'missing' },
              emptyStateDiagnostic: {
                source: date === CLINICAL_TODAY ? 'remote_missing' : 'date_mismatch',
                message: 'No hay censo para esta fecha.',
              },
              onCreateDay: async (...args: unknown[]) => {
                world.createDayCalls.push(args);
                world.hasRecord = true;
                return true;
              },
            },
          },
        }
  );
  mocks.dailyRecordData.mockImplementation(() => ({
    bootstrapPhase: world.hasRecord ? 'record_ready' : 'confirmed_empty',
    record: world.hasRecord ? { date, beds: {} } : null,
  }));
  return world;
};

const censusElement = (date = CLINICAL_TODAY) => (
  <CensusView
    selectedDay={Number(date.slice(-2))}
    selectedMonth={8}
    currentDateString={date}
    showBedManagerModal={false}
    onCloseBedManagerModal={vi.fn()}
  />
);
const renderCensus = (date = CLINICAL_TODAY) => render(censusElement(date));

const waitForRayenToolbar = async () => {
  // Await the same module used by React.lazy, not a wall-clock timeout for its chunk.
  await act(async () => {
    await import('@/features/rayen-import/RayenImportButton');
  });
  return screen.findByTestId('rayen-operations-bar');
};

describe('Crear desde Eloísa · costura CensusView → RayenImportButton', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-10T17:00:00.000Z'));
    vi.clearAllMocks();
    mocks.dailyRecordStatus.mockReturnValue({
      bootstrapPhase: 'confirmed_empty',
      syncStatus: 'idle',
      lastSyncTime: null,
      isInitialRemoteHydrationPending: false,
      isSaving: false,
      hasError: false,
      isIdle: true,
      isSaved: false,
    });
    mocks.refreshHealth.mockResolvedValue(readyHealth);
    mocks.extensionHealth.mockReturnValue({ ...readyHealth, refresh: mocks.refreshHealth });
    mocks.rayenImport.mockReturnValue(importState());
    mocks.triggerImport.mockResolvedValue('started');
  });

  afterEach(() => vi.useRealTimers());

  it('never offers blank creation while the previous census is unavailable', async () => {
    const world = createCensusWorld();
    renderCensus();
    const button = await screen.findByTestId('create-from-rayen-btn');
    expect(button).toHaveTextContent('Copiar censo y sincronizar');
    expect(button).toBeDisabled();
    expect(
      screen.queryByText(/Crear desde Eloísa|Reconstruir desde Eloísa/)
    ).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(world.createDayCalls).toEqual([]);
    expect(mocks.triggerImport).not.toHaveBeenCalled();
  });

  it('keeps the same copy action while the previous-day lookup resolves', async () => {
    const world = createCensusWorld();
    const view = renderCensus();
    const button = await screen.findByTestId('create-from-rayen-btn');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Copiar censo y sincronizar');
    await act(async () => {
      world.previousRecordDate = '2026-09-09';
      view.rerender(censusElement());
    });
    expect(screen.getByTestId('create-from-rayen-btn')).toBe(button);
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('Copiar censo y sincronizar');
    expect(
      screen.queryByText(/Crear desde Eloísa|Reconstruir desde Eloísa|Confirmar censo vacío/)
    ).not.toBeInTheDocument();
  });

  it('copies yesterday, then starts one reviewed Eloísa import', async () => {
    const world = createCensusWorld(CLINICAL_TODAY, '2026-09-09');
    const view = renderCensus();

    const copyButton = await screen.findByTestId('create-from-rayen-btn');
    expect(copyButton).toHaveTextContent('Copiar censo y sincronizar');
    await act(async () => {
      fireEvent.click(copyButton);
    });

    // The mock record store is mutable; render again to represent the real context update.
    view.rerender(censusElement());
    await waitFor(() => expect(screen.getByTestId('census-table')).toBeInTheDocument());
    await waitForRayenToolbar();
    expect(world.createDayCalls).toEqual([['2026-09-09']]);
    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1), { timeout: 10000 });
    expect(mocks.triggerImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
    expect(mocks.refreshHealth).toHaveBeenCalledTimes(1);
  });

  it('starts the reviewed import for a missing historical census older than two months', async () => {
    vi.setSystemTime(new Date('2026-09-23T17:00:00.000Z'));
    const historicalDay = '2026-07-09';
    const world = createCensusWorld(historicalDay, '2026-07-08');
    renderCensus(historicalDay);

    const bootstrapButton = await screen.findByTestId('create-from-rayen-btn');
    await act(async () => {
      fireEvent.click(bootstrapButton);
    });

    await waitForRayenToolbar();
    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1), { timeout: 10000 });
    expect(world.createDayCalls).toEqual([['2026-07-08']]);
    expect(mocks.triggerImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
  });

  it('does not create the day when the extension cannot sync', async () => {
    const world = createCensusWorld();
    const downHealth = {
      connection: 'offline',
      report: null,
      message: 'Ficha Médico no está abierta.',
      canSync: false,
    };
    mocks.refreshHealth.mockResolvedValue(downHealth);
    mocks.extensionHealth.mockReturnValue({ ...downHealth, refresh: mocks.refreshHealth });
    renderCensus();

    const bootstrapButton = await screen.findByTestId(
      'create-from-rayen-btn',
      {},
      { timeout: 3000 }
    );
    await act(async () => {
      fireEvent.click(bootstrapButton);
    });

    await waitFor(() =>
      expect(screen.getByText('Ficha Médico no está abierta.')).toBeInTheDocument()
    );
    expect(world.createDayCalls).toEqual([]);
    expect(mocks.triggerImport).not.toHaveBeenCalled();
    expect(screen.getByTestId('create-from-rayen-btn')).toBeInTheDocument();
  });

  it('keeps the intent alive across a blocked capture and starts once the blocker clears', async () => {
    createCensusWorld(CLINICAL_TODAY, '2026-09-09');
    mocks.triggerImport.mockResolvedValueOnce('blocked').mockResolvedValue('started');
    const view = renderCensus();

    const bootstrapButton = await screen.findByTestId(
      'create-from-rayen-btn',
      {},
      { timeout: 3000 }
    );
    await act(async () => {
      fireEvent.click(bootstrapButton);
    });
    await waitForRayenToolbar();
    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));

    // A blocked attempt leaves no run behind, so CensusView must still hold the request. When the
    // import hook re-publishes (e.g. the census finished loading), the same request fires again.
    const retriedTrigger = vi.fn().mockResolvedValue('started');
    mocks.rayenImport.mockReturnValue(importState({ triggerImport: retriedTrigger }));
    await act(async () => {
      notifyRayenImportUpdate();
      view.rerender(censusElement());
    });

    await waitFor(() => expect(retriedTrigger).toHaveBeenCalledTimes(1));
    expect(retriedTrigger).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
  });

  it('starts the copied day once the previous sync finishes its clinical reading', async () => {
    // Synchronize yesterday, then copy it: yesterday's clinical reading (devices, scales, CUDYR)
    // keeps running for minutes in the shared fill store while today is created.
    createCensusWorld(CLINICAL_TODAY, '2026-09-09');
    expect(beginRayenFill(4)).toBe(true);
    const previousFill = getRayenFillAttemptId();
    // Same gate as the real capture: it records nothing while a clinical reading is running.
    const outcomes: string[] = [];
    mocks.triggerImport.mockImplementation(async () => {
      const outcome = resetRayenFillProgress() ? 'started' : 'blocked';
      outcomes.push(outcome);
      return outcome;
    });
    const view = renderCensus();

    const copyButton = await screen.findByTestId('create-from-rayen-btn', {}, { timeout: 3000 });
    await act(async () => {
      fireEvent.click(copyButton);
    });
    view.rerender(censusElement());
    await waitForRayenToolbar();
    // The request waits in silence: no attempt, so no «todavía está terminando» message.
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.triggerImport).not.toHaveBeenCalled();

    await act(async () => {
      endRayenFill(0, false, previousFill);
    });

    await waitFor(() => expect(outcomes).toContain('started'));
    expect(mocks.triggerImport).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
  });

  /** Lets the person look at yesterday, which has a census, and come back to the copied day. */
  const showYesterdayWhileAway = () => {
    const today = mocks.screenModel.getMockImplementation()!;
    const todayData = mocks.dailyRecordData.getMockImplementation()!;
    const visible = { date: CLINICAL_TODAY };
    const yesterday = '2026-09-09';
    mocks.screenModel.mockImplementation(() =>
      visible.date === yesterday
        ? {
            dayView: {
              kind: 'register',
              registerContentProps: {
                currentDateString: yesterday,
                readOnly: false,
                beds: {},
                visibleBeds: [],
                marginStyle: {},
                stats: null,
                showBedManagerModal: false,
                onCloseBedManagerModal: vi.fn(),
              },
            },
          }
        : today()
    );
    mocks.dailyRecordData.mockImplementation(() =>
      visible.date === yesterday
        ? { bootstrapPhase: 'record_ready', record: { date: yesterday, beds: {} } }
        : todayData()
    );
    return {
      yesterday,
      show: (date: string) => {
        visible.date = date;
        return censusElement(date);
      },
    };
  };

  it("keeps the copied day's sync when the person looks at another day while it waits", async () => {
    // Synchronize yesterday, copy it into today, and glance back at yesterday while yesterday's
    // clinical reading (minutes, up to the 8-minute watchdog) keeps today's sync waiting.
    createCensusWorld(CLINICAL_TODAY, '2026-09-09');
    expect(beginRayenFill(4)).toBe(true);
    const previousFill = getRayenFillAttemptId();
    mocks.triggerImport.mockImplementation(async () =>
      resetRayenFillProgress() ? 'started' : 'blocked'
    );
    const view = renderCensus();
    const copyButton = await screen.findByTestId('create-from-rayen-btn', {}, { timeout: 3000 });
    await act(async () => {
      fireEvent.click(copyButton);
    });
    view.rerender(censusElement());
    await waitForRayenToolbar();
    expect(mocks.triggerImport).not.toHaveBeenCalled();

    const away = showYesterdayWhileAway();
    await act(async () => {
      view.rerender(away.show(away.yesterday));
    });
    await act(async () => {
      view.rerender(away.show(CLINICAL_TODAY));
    });
    await act(async () => {
      endRayenFill(0, false, previousFill);
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });

    // Back on today, the request still belongs to it and starts once the earlier reading ends.
    expect(mocks.triggerImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
    expect(mocks.triggerImport).toHaveBeenCalledTimes(1);
  });

  it("starts the copied day's sync on return when the copy finished while the person was away", async () => {
    const world = createCensusWorld(CLINICAL_TODAY, '2026-09-09');
    let finishCopy!: (copied: boolean) => void;
    const copyWorld = mocks.screenModel.getMockImplementation()!;
    mocks.screenModel.mockImplementation(() => {
      const model = copyWorld();
      if (model.dayView.kind !== 'confirmedEmpty') return model;
      return {
        dayView: {
          ...model.dayView,
          emptyDayPromptProps: {
            ...model.dayView.emptyDayPromptProps,
            onCreateDay: () =>
              new Promise<boolean>(resolve => {
                finishCopy = copied => {
                  world.hasRecord = copied;
                  resolve(copied);
                };
              }),
          },
        },
      };
    });
    const view = renderCensus();
    const copyButton = await screen.findByTestId('create-from-rayen-btn', {}, { timeout: 3000 });
    await act(async () => {
      fireEvent.click(copyButton);
    });

    const away = showYesterdayWhileAway();
    await act(async () => {
      view.rerender(away.show(away.yesterday));
    });
    await waitForRayenToolbar();
    await act(async () => {
      finishCopy(true);
    });
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    // Never for the day on screen: yesterday is not the day that was copied.
    expect(mocks.triggerImport).not.toHaveBeenCalled();

    await act(async () => {
      view.rerender(away.show(CLINICAL_TODAY));
    });
    await waitFor(() => expect(mocks.triggerImport).toHaveBeenCalledTimes(1));
    expect(mocks.triggerImport).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
  });

  it("drops the copied day's sync when the session changes while another day is shown", async () => {
    setSessionGeneration('synthetic-generation-a', 'synthetic-owner-a');
    createCensusWorld(CLINICAL_TODAY, '2026-09-09');
    expect(beginRayenFill(4)).toBe(true);
    const previousFill = getRayenFillAttemptId();
    mocks.triggerImport.mockImplementation(async () =>
      resetRayenFillProgress() ? 'started' : 'blocked'
    );
    try {
      const view = renderCensus();
      const copyButton = await screen.findByTestId('create-from-rayen-btn', {}, { timeout: 3000 });
      await act(async () => {
        fireEvent.click(copyButton);
      });
      view.rerender(censusElement());
      await waitForRayenToolbar();

      const away = showYesterdayWhileAway();
      await act(async () => {
        view.rerender(away.show(away.yesterday));
      });
      await act(async () => {
        setSessionGeneration('synthetic-generation-b', 'synthetic-owner-b');
      });
      await act(async () => {
        view.rerender(away.show(CLINICAL_TODAY));
      });
      await act(async () => {
        endRayenFill(0, false, previousFill);
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
      });

      expect(mocks.triggerImport).not.toHaveBeenCalled();
    } finally {
      setSessionGeneration(null);
    }
  });

  it.each([
    ['another person', 'synthetic-generation-b', 'synthetic-owner-b'],
    ['the same person in a new session', 'synthetic-generation-b', 'synthetic-owner-a'],
    ['a logout', null, null],
  ])('drops a pending start when %s takes over the session', async (_label, generation, owner) => {
    setSessionGeneration('synthetic-generation-a', 'synthetic-owner-a');
    createCensusWorld(CLINICAL_TODAY, '2026-09-09');
    // The previous sync's clinical reading keeps the request waiting across the session change.
    expect(beginRayenFill(4)).toBe(true);
    const previousFill = getRayenFillAttemptId();
    mocks.triggerImport.mockImplementation(async () =>
      resetRayenFillProgress() ? 'started' : 'blocked'
    );
    try {
      const view = renderCensus();
      const copyButton = await screen.findByTestId('create-from-rayen-btn', {}, { timeout: 3000 });
      await act(async () => {
        fireEvent.click(copyButton);
      });
      view.rerender(censusElement());
      await waitForRayenToolbar();
      expect(mocks.triggerImport).not.toHaveBeenCalled();

      await act(async () => {
        setSessionGeneration(generation, owner);
        endRayenFill(0, false, previousFill);
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
      });

      expect(mocks.triggerImport).not.toHaveBeenCalled();
    } finally {
      setSessionGeneration(null);
    }
  });

  it("starts a day copied while another copied day's sync is still running", async () => {
    // Copy today and its sync starts; while it runs, copy another empty day that waits for Eloísa.
    const SECOND_DAY = '2026-09-08';
    const hasRecord: Record<string, boolean> = {};
    let visibleDate = CLINICAL_TODAY;
    mocks.screenModel.mockImplementation(() => {
      const date = visibleDate;
      return hasRecord[date]
        ? {
            dayView: {
              kind: 'register',
              registerContentProps: {
                currentDateString: date,
                readOnly: false,
                beds: {},
                visibleBeds: [],
                marginStyle: {},
                stats: null,
                showBedManagerModal: false,
                onCloseBedManagerModal: vi.fn(),
              },
            },
          }
        : {
            dayView: {
              kind: 'confirmedEmpty',
              emptyDayPromptProps: {
                selectedDay: Number(date.slice(-2)),
                selectedMonth: 8,
                currentDateString: date,
                copySource: {
                  status: 'available',
                  date: date === CLINICAL_TODAY ? '2026-09-09' : '2026-09-07',
                },
                emptyStateDiagnostic: { source: 'date_mismatch', message: 'No hay censo.' },
                onCreateDay: async () => {
                  hasRecord[date] = true;
                  return true;
                },
              },
            },
          };
    });
    mocks.dailyRecordData.mockImplementation(() => ({
      bootstrapPhase: hasRecord[visibleDate] ? 'record_ready' : 'confirmed_empty',
      record: hasRecord[visibleDate] ? { date: visibleDate, beds: {} } : null,
    }));
    const show = (date: string) => {
      visibleDate = date;
      return censusElement(date);
    };
    const startedFor: string[] = [];
    let finishFirst!: (outcome: string) => void;
    mocks.triggerImport.mockImplementation(() => {
      startedFor.push(visibleDate);
      return startedFor.length === 1
        ? new Promise(resolve => (finishFirst = resolve))
        : Promise.resolve('started');
    });
    const copyShownDay = async (view: ReturnType<typeof renderCensus>, date: string) => {
      const copyButton = await screen.findByTestId('create-from-rayen-btn', {}, { timeout: 3000 });
      await act(async () => {
        fireEvent.click(copyButton);
      });
      view.rerender(show(date));
      await waitForRayenToolbar();
    };

    const view = renderCensus();
    await copyShownDay(view, CLINICAL_TODAY);
    await waitFor(() => expect(startedFor).toEqual([CLINICAL_TODAY]));
    const offline = {
      connection: 'offline',
      report: null,
      message: 'Sin extensión.',
      canSync: false,
    };
    mocks.extensionHealth.mockReturnValue({ ...offline, refresh: mocks.refreshHealth });
    await act(async () => {
      view.rerender(show(SECOND_DAY));
    });
    await copyShownDay(view, SECOND_DAY);
    expect(startedFor).toEqual([CLINICAL_TODAY]);
    // Today's sync ends after the second day was copied; it closes only its own request.
    await act(async () => {
      finishFirst('started');
    });
    mocks.extensionHealth.mockReturnValue({ ...readyHealth, refresh: mocks.refreshHealth });
    await act(async () => {
      view.rerender(show(SECOND_DAY));
    });

    await waitFor(() => expect(startedFor).toEqual([CLINICAL_TODAY, SECOND_DAY]));
    expect(mocks.triggerImport).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      reviewRequirement: 'day_bootstrap',
    });
  });
});
