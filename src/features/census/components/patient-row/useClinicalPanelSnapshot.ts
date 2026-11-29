import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  dailyActionNow,
  recordDailyActionTiming,
} from '@/services/observability/dailyActionTiming';
import {
  parseClinicalPanel,
  requestClinicalPanel,
  type ClinicalPanel,
  type RayenClinicalPanelResult,
  type RayenPatientDocument,
} from '@/features/rayen-import/clinical-panel';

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
  }>({
    generation,
    episode: clinicalEpisodeId,
    state: { phase: 'loading' },
    documentState: { phase: 'loading' },
  });
  const pending = useRef<{ episode: string; controller: AbortController } | null>(null);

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
        recordDailyActionTiming('clinical_panel_ready', startedAt, state.phase === 'ready');
        setSnapshot({
          generation,
          episode: clinicalEpisodeId,
          state,
          documentState: documentStateFrom(result),
        });
      })
      .catch(() => {
        if (pending.current !== request || request.controller.signal.aborted || !isSessionShown())
          return;
        recordDailyActionTiming('clinical_panel_ready', startedAt, false);
        const error = {
          phase: 'error' as const,
          message: 'No se pudo cargar el panel clínico. Vuelve a intentar.',
        };
        setSnapshot({ generation, episode: clinicalEpisodeId, state: error, documentState: error });
      })
      .finally(() => {
        if (pending.current === request) pending.current = null;
      });
    return true;
  }, [clinicalEpisodeId, generation]);

  const reload = useCallback(() => {
    if (load()) {
      setSnapshot({
        generation,
        episode: clinicalEpisodeId,
        state: { phase: 'loading' },
        documentState: { phase: 'loading' },
      });
    }
  }, [clinicalEpisodeId, generation, load]);

  useEffect(() => {
    load();
    return () => {
      pending.current?.controller.abort();
      pending.current = null;
    };
  }, [load]);

  // Never expose the previous patient's text during the render before effect cleanup.
  const sameEpisode = snapshot.episode === clinicalEpisodeId && snapshot.generation === generation;
  const shouldReadDocuments =
    documentsOpen && sameEpisode && snapshot.documentState.phase === 'deferred';
  useEffect(() => {
    if (!shouldReadDocuments) return;
    const controller = new AbortController();
    const isSessionShown = sessionEpochGuard(generation);
    const show = (documentState: DocumentState) => {
      if (controller.signal.aborted || !isSessionShown()) return;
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
    reload,
  };
};
