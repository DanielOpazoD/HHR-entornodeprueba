import { countReviewChanges } from './rayenImportUpdatePresentation';
import {
  flushPendingCensusEdits,
  protectCensusDuringSync,
  useCensusSyncProtection,
} from '@/hooks/useCensusSyncProtection';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import React, { startTransition } from 'react';
import { History, RefreshCw, UsersRound } from 'lucide-react';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { useRayenImport } from '../hooks/useRayenImport';
import { useRayenFillProgress } from '../hooks/useRayenFillStatus';
import { useRayenExtensionHealth } from '../hooks/useRayenExtensionHealth';
import { useRayenAutoStartSync } from '../hooks/useRayenAutoStartSync';
import { RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS } from '../bridge/extensionHealthBridge';
import { RayenImportFlowStatus } from './RayenImportFlowStatus';
import { RayenConnectionMonitor } from './RayenConnectionMonitor';
import { useLocalSyncQueue } from './useLocalSyncQueue';
import { SYNC_TONE, SYNC_TONE_INFO_VARIANT } from './syncTone';
import { RayenSyncStatusLine } from './RayenSyncStatusLine';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { formatRayenLastSync, rayenPrimaryActionLabel } from './rayenSyncPresentation';
import type {
  RayenImportCaptureOptions,
  RayenImportTriggerOutcome,
} from '../hooks/useRayenImportCapture';
import { elapsedMilliseconds } from '../domain/rayenSyncPerformance';
import { rayenSyncExecutionDate } from '../hooks/rayenSyncExecutionState';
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

export const RayenImportButton: React.FC<RayenImportButtonProps> = ({
  selectedDate,
  onReviewExit,
  autoStartRequestId,
  onAutoStartHandled,
}) => {
  const [reviewDay, setReviewDay] = React.useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [connectionMonitorOpen, setConnectionMonitorOpen] = React.useState(false);
  const { attention, hasDetails, details } = useLocalSyncQueue(
    connectionMonitorOpen ? 'details' : 'summary'
  );
  const [staffingReviewOpen, setStaffingReviewOpen] = React.useState(false);
  const historyTriggerRef = React.useRef<HTMLButtonElement>(null);
  const {
    policyStatus,
    policyBlockReason,
    execution,
    diff,
    isPreviewOpen,
    result,
    error,
    errorTechnicalDetail,
    isAdmin,
    staffingProposal,
    isStaffingProposalBusy,
    staffingProposalError,
    refreshStaffingProposal,
    triggerImport,
    confirm,
    cancel,
    confirmStaffingProposal,
    dismissStaffingProposal,
    engineHost,
    preloadEngine,
    engineLoadFailed,
  } = useRayenImport(selectedDate);

  // La política global llega por suscripción y parte en `loading`. Ningún intento puede
  // consumirse antes de que esté confirmada: la compuerta de captura lo rechaza de inmediato,
  // así que arrancar aquí sólo gasta la solicitud (el día recién creado quedaba con historial 0).
  const policyReady = policyStatus === 'ready';
  const policyNotice =
    policyBlockReason ?? (policyStatus === 'loading' ? 'La política aún se está cargando.' : null);

  const record = useDailyRecordRecord();
  const fill = useRayenFillProgress();
  const extension = useRayenExtensionHealth();
  const refreshExtension = extension.refresh;
  const selectedRecordIsCurrent = !selectedDate || record?.date === selectedDate;
  const recordForSelectedDate = selectedRecordIsCurrent ? record : null;
  const executionTargetDate = execution?.stage ? rayenSyncExecutionDate(execution) : null;
  const targetDate = executionTargetDate ?? selectedDate ?? recordForSelectedDate?.date ?? null;
  const historyTargetDate = recordForSelectedDate?.date ?? selectedDate ?? targetDate;

  const lastSync = recordForSelectedDate?.rayenSync
    ? formatRayenLastSync(recordForSelectedDate.rayenSync)
    : null;
  const readyToStart =
    policyReady &&
    !policyNotice &&
    extension.canSync &&
    extension.connection !== 'checking' &&
    !isPreviewOpen &&
    !isStaffingProposalBusy;
  const canSync = readyToStart && !fill.running;
  const settledReview =
    !isPreviewOpen &&
    execution?.stage?.type === 'needs_review' &&
    execution.stage.scope === 'post_commit' &&
    recordForSelectedDate?.rayenSync?.status === 'partial';
  const flowStatus = {
    canSync,
    diff,
    fill,
    error: settledReview ? null : error,
    engineLoadFailed,
    hasPersistedSync: Boolean(lastSync),
    persistedSync: recordForSelectedDate?.rayenSync,
    executionStage: settledReview ? null : execution?.stage,
    targetDate,
  };
  const viewModel = buildRayenSyncBarViewModel(flowStatus);
  const mainWorking = viewModel.ariaBusy;
  // The shared single-flight lock can survive this view. It blocks duplicate writes without
  // rewriting a contextual terminal outcome as an active synchronization.
  const captureBlocked = mainWorking || fill.running;
  const syncProtected = useCensusSyncProtection();
  const syncDisabled = !canSync || mainWorking || syncProtected;
  const warmSync = syncDisabled ? undefined : preloadEngine;
  const working = captureBlocked || isStaffingProposalBusy || syncProtected;
  const history = recordForSelectedDate?.rayenSyncHistory ?? [];
  const cases = React.useMemo(() => recoveryCases(recordForSelectedDate), [recordForSelectedDate]);
  const offerReview =
    cases.length > 0 &&
    !working &&
    !isPreviewOpen &&
    !staffingReviewOpen &&
    targetDate === historyTargetDate &&
    execution?.stage?.type !== 'failed';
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
        const health = await refreshExtension({
          timeoutMs: RAYEN_EXTENSION_SYNC_HEALTH_TIMEOUT_MS,
          showChecking: true,
        });
        if (!stillCurrent()) return 'blocked';
        const capture = triggerImport(
          health,
          {
            stagesMs: { preflight: elapsedMilliseconds(startedAt) },
            counters: { requests: 1 },
          },
          options
        );
        // Only code runs in parallel with engine startup. Evidence still needs a validated snapshot.
        if (health.canSync) {
          void Promise.all([
            import('../hooks/prepareRayenStructuralPlan'),
            import('@/services/census/invalidClinicalEpisodeService'),
            import('./RayenImportPreviewModal'),
          ]).catch(() => undefined);
        }
        const outcome = await capture;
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
    [policyReady, refreshExtension, triggerImport]
  );

  useRayenAutoStartSync({
    autoStartRequestId,
    canAutoStart: readyToStart && Boolean(recordForSelectedDate),
    fill,
    onAutoStart: handleSync,
    onAutoStartHandled,
  });
  const pendingChangeCount = countReviewChanges(diff);
  const primaryActionLabel =
    isPreviewOpen && !result && pendingChangeCount > 0
      ? `Revisar ${pendingChangeCount} cambio${pendingChangeCount === 1 ? '' : 's'}`
      : isPreviewOpen && result
        ? 'Revisar conflictos'
        : rayenPrimaryActionLabel(extension.connection, mainWorking);

  if (reviewDay && reviewDay !== historyTargetDate) setReviewDay(null);
  if (useChangedOnRender([staffingProposal]) && !staffingProposal) setStaffingReviewOpen(false);

  const handleConfirmStaffingProposal = async (): Promise<void> => {
    if (await confirmStaffingProposal()) setStaffingReviewOpen(false);
  };
  const handleDismissStaffingProposal = (): void => {
    dismissStaffingProposal();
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
      const proposal = await refreshStaffingProposal();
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
            hasDetails ? (
              <React.Suspense fallback={null}>
                <RayenSyncQueueDetails {...details} working={working} isAdmin={isAdmin} />
              </React.Suspense>
            ) : null
          }
          lastSyncLine={
            <RayenSyncStatusLine
              pending={working ? null : attention}
              onOpen={() => setConnectionMonitorOpen(true)}
            >
              {offerReview ? (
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
                    !!recordForSelectedDate?.rayenSync?.coverage?.issues?.length ||
                    !!history.find(e => e.id === recordForSelectedDate?.rayenSync?.runId)
                      ?.structuralReview?.issues?.length
                  }
                  technicalDetail={isAdmin ? errorTechnicalDetail : null}
                  compactFallback={lastSync ? `Última ${lastSync}` : 'Aún sin sincronizar hoy'}
                />
              )}
            </RayenSyncStatusLine>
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
            {attention && (
              <span
                className={`absolute -right-0.5 -top-0.5 size-2 rounded-full border border-white ${
                  working ? SYNC_TONE_INFO_VARIANT.idle.dot : SYNC_TONE[attention].dot
                }`}
                data-tone={working ? undefined : attention}
                data-testid="rayen-sync-history-indicator"
                aria-hidden="true"
              />
            )}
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
            aria-busy={mainWorking || extension.connection === 'checking'}
            title={
              // La política se antepone a la extensión: sin política confirmada
              // la corrida no puede aplicar aunque Eloísa esté perfecta, y ese
              // es el caso que gastaba la captura completa antes de fallar.
              // `loading` también deshabilita, con su propio motivo: el clic
              // prematuro sólo producía un error inmediato.
              policyNotice ??
              (fill.running && !mainWorking
                ? 'Espera a que termine la lectura clínica en curso.'
                : !extension.canSync && extension.connection !== 'checking'
                  ? extension.message
                  : 'Sincronizar con Eloísa')
            }
            data-module="rayen-import"
            data-testid="rayen-import-button"
            className={`inline-flex h-7 w-28 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-md bg-teal-700 px-1.5 py-0 text-[10px] font-semibold text-white transition-colors hover:bg-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 ${
              mainWorking || extension.connection === 'checking'
                ? 'disabled:cursor-progress'
                : 'disabled:cursor-not-allowed disabled:opacity-70'
            }`}
          >
            <RefreshCw
              size={13}
              strokeWidth={1.5}
              className={
                extension.connection === 'checking' && !mainWorking
                  ? 'motion-safe:animate-spin'
                  : undefined
              }
              aria-hidden="true"
            />
            {primaryActionLabel}
          </button>
        </div>
      </div>

      <React.Suspense fallback={null}>
        {reviewDay && recordForSelectedDate?.date === reviewDay && !isPreviewOpen && (
          <RayenRecoveryModal
            onReviewExit={onReviewExit}
            record={recordForSelectedDate}
            cases={cases}
            onClose={() => setReviewDay(null)}
          />
        )}
      </React.Suspense>
      {isPreviewOpen && (
        <React.Suspense fallback={null}>
          <RayenImportPreviewModal
            isOpen
            diff={diff}
            stage={execution?.stage}
            error={error}
            isApplied={Boolean(result)}
            targetDate={targetDate}
            onConfirm={confirm}
            onCancel={cancel}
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
              recordForSelectedDate && !working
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
      {engineHost}
    </div>
  );
};
