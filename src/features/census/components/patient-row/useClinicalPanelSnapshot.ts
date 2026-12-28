import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  dailyActionNow,
  recordDailyActionTiming,
} from '@/services/observability/dailyActionTiming';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import {
  parseClinicalPanel,
  requestClinicalPanel,
  subscribeToRayenExtensionHealthPush,
  type ClinicalPanel,
  type RayenClinicalPanelResult,
  type RayenPatientDocument,
} from '@/features/rayen-import/clinical-panel';

const AUTO_RECOVERY_COOLDOWN_MS = 2_000;
const MAX_CONSECUTIVE_AUTO_RECOVERIES = 3;

export type PanelState =
  | { phase: 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; panel: ClinicalPanel };

export type DocumentState =
  | { phase: 'loading' | 'deferred' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; documents: RayenPatientDocument[] };

const documentStateFrom = (result: RayenClinicalPanelResult): DocumentState => {
  if (result.documentError) return { phase: 'error', message: result.documentError };
  if (result.documents) return { phase: 'ready', documents: result.documents };
  if (result.documentsDeferred) return { phase: 'deferred' };
  if (result.error) return { phase: 'error', message: result.error };
  return {
    phase: 'error',
    message: 'La extensión instalada es anterior al Gestor documental. Recárgala en Chrome.',
  };
};

const panelStateFrom = (result: RayenClinicalPanelResult): PanelState =>
  result.error
    ? { phase: 'error', message: result.error }
    : { phase: 'ready', panel: parseClinicalPanel(result.events, result.carePlan) };

export const useClinicalPanelSnapshot = (clinicalEpisodeId: string, documentsOpen = false) => {
  const generation = useSessionEpoch();
  const [snapshot, setSnapshot] = useState<{
    generation: number;
    episode: string;
    state: PanelState;
    documentState: DocumentState;
    isRefreshing: boolean;
    refreshError: string | null;
    loadedAt: string | null;
  }>({
    generation,
    episode: clinicalEpisodeId,
    state: { phase: 'loading' },
    documentState: { phase: 'loading' },
    isRefreshing: false,
    refreshError: null,
    loadedAt: null,
  });
  const pending = useRef<{ episode: string; controller: AbortController } | null>(null);
  const autoRecovery = useRef({ count: 0, lastAt: 0 });

  const load = useCallback(() => {
    // Repeated clicks share the active read instead of launching overlapping snapshots.
    if (pending.current?.episode === clinicalEpisodeId) return false;
    pending.current?.controller.abort();
    const request = { episode: clinicalEpisodeId, controller: new AbortController() };
    const startedAt = dailyActionNow();
    const isSessionShown = sessionEpochGuard(generation);
    pending.current = request;
    void requestClinicalPanel(clinicalEpisodeId, undefined, request.controller.signal, {
      section: 'clinical',
    })
      .then(result => {
        if (pending.current !== request || request.controller.signal.aborted || !isSessionShown())
          return;
        const state = panelStateFrom(result);
        const loadedAt = state.phase === 'ready' ? calendarStampInClinicalTimeZone().hhmm : null;
        if (state.phase === 'ready') autoRecovery.current = { count: 0, lastAt: 0 };
        recordDailyActionTiming('clinical_panel_ready', startedAt, state.phase === 'ready');
        setSnapshot(previous => {
          const keepExistingReady =
            state.phase === 'error' &&
            previous.generation === generation &&
            previous.episode === clinicalEpisodeId &&
            previous.state.phase === 'ready';
          if (keepExistingReady) {
            return { ...previous, isRefreshing: false, refreshError: state.message };
          }
          return {
            generation,
            episode: clinicalEpisodeId,
            state,
            documentState: documentStateFrom(result),
            isRefreshing: false,
            refreshError: null,
            loadedAt,
          };
        });
      })
      .catch(() => {
        if (pending.current !== request || request.controller.signal.aborted || !isSessionShown())
          return;
        recordDailyActionTiming('clinical_panel_ready', startedAt, false);
        const errorMessage = 'No se pudo cargar el panel clínico. Vuelve a intentar.';
        setSnapshot(previous => {
          const keepExistingReady =
            previous.generation === generation &&
            previous.episode === clinicalEpisodeId &&
            previous.state.phase === 'ready';
          if (keepExistingReady) {
            return { ...previous, isRefreshing: false, refreshError: errorMessage };
          }
          const error = { phase: 'error' as const, message: errorMessage };
          return {
            generation,
            episode: clinicalEpisodeId,
            state: error,
            documentState: error,
            isRefreshing: false,
            refreshError: null,
            loadedAt: null,
          };
        });
      })
      .finally(() => {
        if (pending.current === request) pending.current = null;
      });
    return true;
  }, [clinicalEpisodeId, generation]);

  const triggerReload = useCallback(() => {
    if (load()) {
      setSnapshot(previous => {
        if (
          previous.generation === generation &&
          previous.episode === clinicalEpisodeId &&
          previous.state.phase === 'ready'
        ) {
          return { ...previous, isRefreshing: true, refreshError: null };
        }
        return {
          generation,
          episode: clinicalEpisodeId,
          state: { phase: 'loading' },
          documentState: { phase: 'loading' },
          isRefreshing: false,
          refreshError: null,
          loadedAt: null,
        };
      });
    }
  }, [clinicalEpisodeId, generation, load]);

  const retryDocuments = useCallback(() => {
    setSnapshot(previous =>
      previous.generation === generation &&
      previous.episode === clinicalEpisodeId &&
      previous.documentState.phase === 'error'
        ? { ...previous, documentState: { phase: 'deferred' } }
        : previous
    );
  }, [clinicalEpisodeId, generation]);

  const reload = useCallback(() => {
    autoRecovery.current = { count: 0, lastAt: 0 };
    triggerReload();
  }, [triggerReload]);

  useEffect(() => {
    autoRecovery.current = { count: 0, lastAt: 0 };
    load();
    return () => {
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [load]);

  // Never expose the previous patient's text during the render before effect cleanup.
  const sameEpisode = snapshot.episode === clinicalEpisodeId && snapshot.generation === generation;
  const inPanelError =
    sameEpisode && (snapshot.state.phase === 'error' || snapshot.refreshError !== null);
  const inDocumentError = documentsOpen && sameEpisode && snapshot.documentState.phase === 'error';
  // Automatically recover when Eloísa health reports ready, connectivity returns, or the tab regains visibility.
  useEffect(() => {
    if (!inPanelError && !inDocumentError) return undefined;
    const tryRecover = (): void => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (
        autoRecovery.current.count >= MAX_CONSECUTIVE_AUTO_RECOVERIES ||
        now - autoRecovery.current.lastAt < AUTO_RECOVERY_COOLDOWN_MS
      ) {
        return;
      }
      autoRecovery.current = { count: autoRecovery.current.count + 1, lastAt: now };
      if (inPanelError) triggerReload();
      else retryDocuments();
    };
    const unsubscribeHealth =
      typeof subscribeToRayenExtensionHealthPush === 'function'
        ? subscribeToRayenExtensionHealthPush(report => {
            if (report.fichaMedico.status === 'ready') tryRecover();
          })
        : () => {};
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible') tryRecover();
    };
    window.addEventListener('online', tryRecover);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      unsubscribeHealth();
      window.removeEventListener('online', tryRecover);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [inPanelError, inDocumentError, triggerReload, retryDocuments]);
  const shouldReadDocuments =
    documentsOpen && sameEpisode && snapshot.documentState.phase === 'deferred';
  useEffect(() => {
    if (!shouldReadDocuments) return;
    const controller = new AbortController();
    const isSessionShown = sessionEpochGuard(generation);
    const show = (documentState: DocumentState) => {
      if (controller.signal.aborted || !isSessionShown()) return;
      if (documentState.phase === 'ready') autoRecovery.current = { count: 0, lastAt: 0 };
      setSnapshot(previous =>
        previous.generation === generation &&
        previous.episode === clinicalEpisodeId &&
        previous.documentState.phase === 'deferred'
          ? { ...previous, documentState }
          : previous
      );
    };
    void requestClinicalPanel(clinicalEpisodeId, undefined, controller.signal, {
      section: 'documents',
    })
      .then(result => show(documentStateFrom(result)))
      .catch(() =>
        show({ phase: 'error', message: 'No se pudo cargar el listado de documentos.' })
      );
    return () => controller.abort();
  }, [shouldReadDocuments, clinicalEpisodeId, generation]);

  return {
    state: sameEpisode ? snapshot.state : { phase: 'loading' as const },
    documentState:
      sameEpisode && !shouldReadDocuments ? snapshot.documentState : { phase: 'loading' as const },
    isRefreshing: sameEpisode ? snapshot.isRefreshing : false,
    refreshError: sameEpisode ? snapshot.refreshError : null,
    loadedAt: sameEpisode ? snapshot.loadedAt : null,
    reload,
  };
};
