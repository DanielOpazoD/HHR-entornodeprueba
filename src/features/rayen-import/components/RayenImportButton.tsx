import { countReviewChanges } from './rayenImportUpdatePresentation';
import {
  flushPendingCensusEdits,
  protectCensusDuringSync,
  useCensusSyncProtection,
} from '@/hooks/useCensusSyncProtection';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import React, { startTransition } from 'react';
import { History, RefreshCw, UsersRound } from 'lucide-react';
import { useRepositories } from '@/context/RepositoryContext';
import { readConfirmedCensus } from '../workflow/rayenSyncRecordAccess';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { useRayenImport, type UseRayenImportReturn } from '../hooks/useRayenImport';
import { useRayenFillProgress, type RayenFillProgress } from '../hooks/useRayenFillStatus';
import { useRayenExtensionHealth } from '../hooks/useRayenExtensionHealth';
import { useRayenAutoStartSync } from '../hooks/useRayenAutoStartSync';
import { RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS } from '../bridge/extensionHealthBridge';
import { RayenImportFlowStatus } from './RayenImportFlowStatus';
import { RayenConnectionMonitor } from './RayenConnectionMonitor';
import { useSyncQueueMonitor } from '../hooks/useSyncQueueMonitor';
import { SYNC_TONE } from './syncTone';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { formatRayenLastSync, rayenPrimaryActionLabel } from './rayenSyncPresentation';
import type {
  RayenImportCaptureOptions,
  RayenImportTriggerOutcome,
} from '../hooks/useRayenImportCapture';
import { elapsedMilliseconds } from '../domain/rayenSyncPerformance';
import { rayenSyncExecutionDate } from '../workflow/rayenSyncExecutionState';
import { buildRayenSyncBarViewModel } from './rayenSyncBarViewModel';
import { recoveryCases } from '../domain/rayenRecoveryCases';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

// The sync history is an on-demand panel that only matters while Eloísa is connected, so its
// sections and technical metrics stay out of the census view and the PWA precache.
const RayenSyncQueueDetails = lazyWithRetry(() =>
  import('./RayenSyncQueueDetails').then(module => ({ default: module.RayenSyncQueueDetails }))
);

const LazyRayenSyncHistoryModal = lazyWithRetry(() =>
  import('./RayenSyncHistoryModal').then(module => ({ default: module.RayenSyncHistoryModal }))
);

// Review is opened after a capture; it contains no writes and confirmation remains explicit.
const RayenImportPreviewModal = lazyWithRetry(() =>
  import('./RayenImportPreviewModal').then(module => ({ default: module.RayenImportPreviewModal }))
);

// Staffing review opens only when the operator clicks «Dotación» and Eloísa returns a proposal.
const RayenNursingShiftProposalModal = lazyWithRetry(() =>
  import('./RayenNursingShiftProposalModal').then(module => ({
    default: module.RayenNursingShiftProposalModal,
  }))
);

const loadRecovery = () =>
  import('./RayenRecoveryModal').then(module => ({ default: module.RayenRecoveryModal }));
const RayenRecoveryModal = lazyWithRetry(loadRecovery);

interface RayenImportButtonProps {
  onReviewExit?: import('../domain/rayenRecoveryCases').ReviewExit;
  selectedDate?: string;
  autoStartRequestId?: number;
  /** Receives the id it handled, so a request made meanwhile (another copied day) survives. */
  onAutoStartHandled?: (requestId: number) => void;
}

const SYNC_QUEUE_PAGE_SIZE = 12;

function useLocalSyncQueue(enabled: boolean) {
  const [limit, setLimit] = React.useState(SYNC_QUEUE_PAGE_SIZE);
  // Request one extra row to decide whether the next page exists.
  const { stats, operations, refresh } = useSyncQueueMonitor({
    enabled,
    operationLimit: enabled ? limit + 1 : 0,
  });
  return {
    stats,
    refresh,
    operations: operations.slice(0, limit),
    pagination: {
      hasMore: operations.length > limit,
      onShowMore: () => setLimit(value => value + SYNC_QUEUE_PAGE_SIZE),
    },
  };
}

// Progress follows the running capture. History and review always belong to the selected census.
function syncDay(
  selectedDate: string | undefined,
  record: ReturnType<typeof useDailyRecordRecord>,
  { execution, isPreviewOpen, diff, error, engineLoadFailed }: UseRayenImportReturn,
  fill: RayenFillProgress,
  canSync: boolean
) {
  const stage = execution?.stage;
  const captureDate = stage ? rayenSyncExecutionDate(execution) : null;
  const targetDate = captureDate ?? selectedDate ?? record?.date ?? null;
  const historyTargetDate = record?.date ?? selectedDate ?? targetDate;
  const persistedSync = record?.rayenSync;
  const lastSync = persistedSync ? formatRayenLastSync(persistedSync) : null;
  const settled =
    !isPreviewOpen &&
    stage?.type === 'needs_review' &&
    stage.scope === 'post_commit' &&
    persistedSync?.status === 'partial';
  const flowStatus = {
    canSync,
    diff,
    fill,
    error: settled ? null : error,
    engineLoadFailed,
    hasPersistedSync: Boolean(lastSync),
    persistedSync,
    executionStage: settled ? null : stage,
    targetDate,
  };
  return { historyTargetDate, lastSync, flowStatus };
}

export const RayenImportButton: React.FC<RayenImportButtonProps> = ({
  selectedDate,
  onReviewExit,
  autoStartRequestId,
  onAutoStartHandled,
}) => {
  const [reviewDay, setReviewDay] = React.useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [connectionMonitorOpen, setConnectionMonitorOpen] = React.useState(false);
  const details = useLocalSyncQueue(connectionMonitorOpen);
  const [staffingReviewOpen, setStaffingReviewOpen] = React.useState(false);
  const historyTriggerRef = React.useRef<HTMLButtonElement>(null);
  const sync = useRayenImport(selectedDate);
  const {
    policyStatus,
    isPreviewOpen,
    isAdmin,
    staffingProposal,
    isStaffingProposalBusy,
    staffingProposalError,
    triggerImport,
  } = sync;
  // Wait for the policy before consuming the automatic request for a newly created day.
  const policyReady = policyStatus === 'ready';
  const policyNotice =
    sync.policyBlockReason ??
    (policyStatus === 'loading' ? 'La política aún se está cargando.' : null);
  const { dailyRecord } = useRepositories();
  const currentRecord = useDailyRecordRecord();
  const selectedRecordIsCurrent = !selectedDate || currentRecord?.date === selectedDate;
  const record = selectedRecordIsCurrent ? currentRecord : null;
  const fill = useRayenFillProgress();
  const extension = useRayenExtensionHealth();
  const refreshExtension = extension.refresh;
  const checking = extension.connection === 'checking';
  const readyToStart =
    policyReady &&
    !policyNotice &&
    extension.canSync &&
    !checking &&
    !isPreviewOpen &&
    !isStaffingProposalBusy;
  const { historyTargetDate, lastSync, flowStatus } = syncDay(
    selectedDate,
    record,
    sync,
    fill,
    readyToStart && !fill.running
  );
  const { targetDate, persistedSync } = flowStatus;
  const viewModel = buildRayenSyncBarViewModel(flowStatus);
  const mainWorking = viewModel.ariaBusy;
  // The shared single-flight lock can survive this view. It blocks duplicate writes without
  // rewriting a contextual terminal outcome as an active synchronization.
  const syncBusy = mainWorking || checking;
  const syncProtected = useCensusSyncProtection();
  const syncDisabled = !flowStatus.canSync || mainWorking || syncProtected;
  const warmSync = syncDisabled ? undefined : sync.preloadEngine;
  const readyDay = readyToStart && selectedDate ? record?.date : undefined;
  const working = mainWorking || fill.running || isStaffingProposalBusy || syncProtected;
  const history = record?.rayenSyncHistory ?? [];
  const cases = React.useMemo(() => recoveryCases(record), [record]);
  const offerReview =
    cases.length > 0 &&
    !working &&
    !isPreviewOpen &&
    !staffingReviewOpen &&
    targetDate === historyTargetDate &&
    flowStatus.executionStage?.type !== 'failed';
  // Only warm the code when there is something to resolve. Opening still owns retry and errors.
  React.useEffect(() => {
    if (offerReview) void loadRecovery().catch(() => undefined);
  }, [offerReview]);
  // Leaving the day invalidates this attempt even if the user returns before Eloísa responds.
  const staffingCheck = React.useRef<symbol | null>(null);
  const preflightRef = React.useRef<symbol | null>(null);
  React.useLayoutEffect(
    () => () => {
      preflightRef.current = null;
      staffingCheck.current = null;
    },
    [historyTargetDate]
  );
  const handleSync = React.useCallback(
    async (options?: RayenImportCaptureOptions): Promise<RayenImportTriggerOutcome> => {
      if (!policyReady || preflightRef.current) return 'blocked';
      const attempt = Symbol();
      preflightRef.current = attempt;
      const author = guardAuthoringSession();
      const stillCurrent = () => preflightRef.current === attempt && author.isCurrent();
      let release: (() => void) | undefined;
      try {
        const pending = flushPendingCensusEdits();
        if ((pending && !(await pending)) || !stillCurrent()) return 'blocked';
        release = protectCensusDuringSync();
        const startedAt = Date.now();
        // Only read the already visible HHR day. Eloísa still requires both verified sessions.
        const census = readyDay ? readConfirmedCensus(dailyRecord, readyDay) : undefined;
        if (census) {
          // Direct clicks and automatic starts may have skipped hover/focus. Load code only.
          warmSync?.();
          // Observe abandoned attempts too. Capture still awaits the original read, including failures.
          void Promise.all([
            census,
            import('../workflow/prepareRayenStructuralPlan'),
            import('@/services/repositories/invalidClinicalEpisodeService'),
            import('./RayenImportPreviewModal'),
          ]).catch(() => undefined);
        }
        const health = await refreshExtension({
          timeoutMs: RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
          showChecking: true,
        });
        if (!stillCurrent()) return 'blocked';
        const outcome = await triggerImport(
          health,
          {
            stagesMs: { preflight: elapsedMilliseconds(startedAt) },
            counters: { requests: 1 },
          },
          census && health.canSync ? { ...options, census } : options
        );
        if (outcome === 'started' && health.canSync && stillCurrent()) {
          // Warm the clinical save during capture, never for a blocked or superseded click.
          void import('../bridge/rayenClinicalEnrichmentBatchClient').then(
            ({ warmRayenClinicalEnrichmentBatch }) => {
              if (author.isCurrent()) void warmRayenClinicalEnrichmentBatch();
            },
            () => undefined
          );
        }
        return outcome;
      } finally {
        release?.();
        if (preflightRef.current === attempt) preflightRef.current = null;
      }
    },
    [policyReady, refreshExtension, triggerImport, dailyRecord, readyDay, warmSync]
  );

  useRayenAutoStartSync({
    autoStartRequestId,
    canAutoStart: readyToStart && Boolean(record),
    fill,
    onAutoStart: handleSync,
    onAutoStartHandled,
  });
  const pendingChangeCount = isPreviewOpen && !sync.result ? countReviewChanges(sync.diff) : 0;
  const retry = !syncDisabled && !syncBusy && flowStatus.executionStage?.type === 'failed';
  const primaryActionLabel =
    pendingChangeCount > 0
      ? `Revisar ${pendingChangeCount} cambio${pendingChangeCount === 1 ? '' : 's'}`
      : isPreviewOpen && sync.result
        ? 'Revisar conflictos'
        : retry
          ? 'Volver a sincronizar'
          : rayenPrimaryActionLabel(extension.connection, mainWorking);

  if (reviewDay && reviewDay !== historyTargetDate) setReviewDay(null);
  if (useChangedOnRender([staffingProposal]) && !staffingProposal) setStaffingReviewOpen(false);

  const handleConfirmStaffingProposal = async (): Promise<void> => {
    if (await sync.confirmStaffingProposal()) setStaffingReviewOpen(false);
  };
  const handleDismissStaffingProposal = (): void => {
    sync.dismissStaffingProposal();
    setStaffingReviewOpen(false);
  };
  const handleStaffingReview = async (): Promise<void> => {
    if (!selectedRecordIsCurrent || staffingCheck.current) return;
    const attempt = Symbol();
    staffingCheck.current = attempt;
    const session = guardAuthoringSession();
    const current = () => staffingCheck.current === attempt && session.isCurrent();
    try {
      const health = await refreshExtension();
      if (!current()) return;
      const fichaMedicoReady =
        health.connection === 'ready' || health.report?.fichaMedico.status === 'ready';
      if (!fichaMedicoReady) {
        setConnectionMonitorOpen(true);
        return;
      }
      const proposal = await sync.refreshStaffingProposal();
      if (proposal && current()) setStaffingReviewOpen(true);
    } finally {
      if (staffingCheck.current === attempt) staffingCheck.current = null;
    }
  };
  const closeHistory = React.useCallback(() => {
    setHistoryOpen(false);
    queueMicrotask(() => historyTriggerRef.current?.focus());
  }, []);

  return (
    <div
      className={`h-full min-h-[76px] w-full rounded-lg border border-slate-200/90 bg-white ${
        connectionMonitorOpen ? 'relative z-[70]' : ''
      }`}
      data-testid="rayen-operations-bar"
      // El header del censo (stacking context por animate-fade-in) se eleva vía
      // has-[[data-overlay-open]] SOLO mientras un popover de la barra está
      // abierto; un z estático en el header tapaba los menús de la primera fila
      // y del toolbar (cazado por e2e-critical).
      data-overlay-open={connectionMonitorOpen ? 'true' : undefined}
    >
      <div className="flex h-full min-w-0 flex-col justify-between gap-1.5 px-2 py-[3px]">
        <RayenConnectionMonitor
          extension={extension}
          working={working}
          syncQueueDetail={
            connectionMonitorOpen ? (
              <React.Suspense fallback={null}>
                <RayenSyncQueueDetails {...details} working={working} isAdmin={isAdmin} />
              </React.Suspense>
            ) : null
          }
          lastSyncLine={
            offerReview ? (
              <button
                type="button"
                onClick={() => startTransition(() => setReviewDay(historyTargetDate))}
                className="flex h-4 w-full items-center justify-between gap-1 rounded text-[10px] font-medium text-slate-600 hover:bg-teal-50"
                data-testid="rayen-resolve"
              >
                {cases.length === 1 ? '1 situación' : cases.length + ' situaciones'}{' '}
                <span className="font-bold text-teal-800 underline underline-offset-2">
                  Resolver
                </span>
              </button>
            ) : (
              <RayenImportFlowStatus
                {...flowStatus}
                viewModel={viewModel}
                quietPartial={
                  !!persistedSync?.coverage?.issues?.length ||
                  !!history.find(e => e.id === persistedSync?.runId)?.structuralReview?.issues
                    ?.length
                }
                technicalDetail={isAdmin ? sync.errorTechnicalDetail : null}
                compactFallback={lastSync ? `Última ${lastSync}` : 'Aún sin sincronizar hoy'}
              />
            )
          }
          open={connectionMonitorOpen}
          onOpenChange={setConnectionMonitorOpen}
        />

        <div className="flex min-w-0 items-center justify-end gap-1">
          <button
            ref={historyTriggerRef}
            type="button"
            // A transition keeps the toolbar as it is until the module is ready; a fallback shown
            // first would make React hold the dialog back 300 ms.
            onClick={() => startTransition(() => setHistoryOpen(true))}
            aria-label={`Abrir historial de sincronización del día, ${history.length} eventos`}
            title={`Historial de sincronización · ${history.length} evento${history.length === 1 ? '' : 's'}`}
            data-testid="rayen-sync-history-button"
            className="relative inline-flex size-7 min-h-7 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 transition-colors hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
          >
            <History size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void handleStaffingReview()}
            disabled={!selectedRecordIsCurrent || working}
            aria-label="Sincronizar dotación clínica"
            aria-busy={isStaffingProposalBusy}
            title={
              staffingProposalError ??
              'Leer y revisar Enfermería y TENS sin modificar camas ni datos clínicos'
            }
            data-testid="rayen-staffing-review-button"
            className={`relative inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-md border bg-white px-1.5 py-0 text-[10px] font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-50 ${
              staffingProposalError
                ? `${SYNC_TONE.review.control} ${SYNC_TONE.review.hover}`
                : 'border-slate-200 text-slate-600 hover:border-teal-200 hover:bg-teal-50 hover:text-teal-700'
            }`}
          >
            {isStaffingProposalBusy ? (
              <RefreshCw size={14} className="motion-safe:animate-spin" aria-hidden="true" />
            ) : (
              <UsersRound size={14} aria-hidden="true" />
            )}
            Dotación
            {staffingProposal && !isStaffingProposalBusy && (
              <span
                className="absolute -right-0.5 -top-0.5 size-2 rounded-full border border-white bg-teal-500"
                aria-hidden="true"
              />
            )}
          </button>
          <button
            type="button"
            onClick={() => void handleSync()}
            disabled={syncDisabled}
            onPointerEnter={warmSync}
            onFocus={warmSync}
            aria-busy={syncBusy}
            title={
              // Explain the policy block first, even when the extension is ready.
              policyNotice ??
              (fill.running && !mainWorking
                ? 'Espera a que termine la lectura clínica en curso.'
                : !extension.canSync && !checking
                  ? extension.message
                  : retry
                    ? 'Volver a sincronizar con Eloísa'
                    : 'Sincronizar con Eloísa')
            }
            data-module="rayen-import"
            data-testid="rayen-import-button"
            className={`inline-flex h-7 ${retry ? 'w-32' : 'w-28'} shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md bg-teal-700 px-1.5 py-0 text-[10px] font-semibold text-white transition-colors hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 ${
              syncBusy
                ? 'disabled:cursor-progress'
                : 'disabled:cursor-not-allowed disabled:opacity-70'
            }`}
          >
            <RefreshCw
              size={13}
              strokeWidth={1.5}
              className={checking && !mainWorking ? 'motion-safe:animate-spin' : undefined}
              aria-hidden="true"
            />
            {primaryActionLabel}
          </button>
        </div>
      </div>

      <React.Suspense fallback={null}>
        {reviewDay && record?.date === reviewDay && !isPreviewOpen && (
          <RayenRecoveryModal
            onReviewExit={onReviewExit}
            record={record}
            cases={cases}
            onClose={() => setReviewDay(null)}
          />
        )}
      </React.Suspense>
      {isPreviewOpen && (
        <React.Suspense fallback={null}>
          <RayenImportPreviewModal
            isOpen
            diff={sync.diff}
            stage={sync.execution?.stage}
            error={sync.error}
            isApplied={Boolean(sync.result)}
            targetDate={targetDate}
            onConfirm={sync.confirm}
            onCancel={sync.cancel}
          />
        </React.Suspense>
      )}
      <React.Suspense fallback={null}>
        {historyOpen && (
          <LazyRayenSyncHistoryModal
            isOpen
            isAdmin={isAdmin}
            history={history}
            targetDate={historyTargetDate}
            onClose={closeHistory}
            onOpenDecisions={
              record && !working
                ? () => {
                    closeHistory();
                    setReviewDay(historyTargetDate);
                  }
                : undefined
            }
          />
        )}
      </React.Suspense>
      {!isPreviewOpen && staffingReviewOpen && staffingProposal && (
        <React.Suspense fallback={null}>
          <RayenNursingShiftProposalModal
            proposal={staffingProposal}
            isBusy={isStaffingProposalBusy}
            error={staffingProposalError}
            onConfirm={handleConfirmStaffingProposal}
            onCancel={handleDismissStaffingProposal}
          />
        </React.Suspense>
      )}
      {sync.engineHost}
    </div>
  );
};
