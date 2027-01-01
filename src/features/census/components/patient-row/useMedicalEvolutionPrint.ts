import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ClinicalPanelEntry } from '@/features/rayen-import/clinical-panel';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { onSessionChange, sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { printHtmlDocument } from '@/features/census/services/printIframeDocument';
import {
  buildMedicalEvolutionPrintHtml,
  type PrintableMedicalEvolutionPatient,
} from './clinicalEvolutionPrint';

interface UseMedicalEvolutionPrintOptions {
  episodeId: string;
  patient: PrintableMedicalEvolutionPatient | null;
  onError?: (message: string) => void;
}

interface UseMedicalEvolutionPrintResult {
  printingEntryId: string | null;
  printError: string | null;
  printEvolution: (entry: ClinicalPanelEntry) => Promise<void>;
}

/**
 * Coordinates printing a single medical evolution in a hidden iframe while preventing duplicate
 * print dialogs and cancelling any pending load on unmount, patient switch or session change.
 */
export const useMedicalEvolutionPrint = ({
  episodeId,
  patient,
  onError,
}: UseMedicalEvolutionPrintOptions): UseMedicalEvolutionPrintResult => {
  const generation = useSessionEpoch();
  const isSessionShown = sessionEpochGuard(generation);
  const mounted = useRef(false);
  const operation = useRef<AbortController | null>(null);
  const onErrorRef = useRef(onError);
  const [status, setStatus] = useState<{
    generation: number;
    episodeId: string;
    printingEntryId: string | null;
    printError: string | null;
  }>({ generation, episodeId, printingEntryId: null, printError: null });

  const isSameScope = status.generation === generation && status.episodeId === episodeId;
  const printingEntryId = isSameScope ? status.printingEntryId : null;
  const printError = isSameScope ? status.printError : null;

  useLayoutEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useLayoutEffect(() => {
    mounted.current = true;
    const cancel = () => {
      operation.current?.abort();
      operation.current = null;
    };
    const unsubscribe = onSessionChange(() => {
      cancel();
      setStatus({ generation, episodeId, printingEntryId: null, printError: null });
    });
    return () => {
      mounted.current = false;
      cancel();
      unsubscribe();
    };
  }, [episodeId, generation]);

  const printEvolution = useCallback(
    async (entry: ClinicalPanelEntry): Promise<void> => {
      if (!patient || operation.current || !isSessionShown()) return;
      const controller = new AbortController();
      operation.current = controller;
      setStatus({ generation, episodeId, printingEntryId: entry.id, printError: null });
      try {
        await printHtmlDocument(
          buildMedicalEvolutionPrintHtml({
            patient,
            entry,
            printedAt: new Date(),
          }),
          controller.signal
        );
      } catch (error) {
        const aborted =
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError');
        if (!aborted && mounted.current && isSessionShown()) {
          const message = 'No se pudo preparar la impresión de la evolución médica.';
          setStatus({ generation, episodeId, printingEntryId: null, printError: message });
          onErrorRef.current?.(message);
        }
      } finally {
        if (operation.current === controller) {
          operation.current = null;
          if (mounted.current) {
            setStatus(current =>
              current.generation === generation &&
              current.episodeId === episodeId &&
              current.printingEntryId === entry.id
                ? { ...current, printingEntryId: null }
                : current
            );
          }
        }
      }
    },
    [episodeId, generation, isSessionShown, patient]
  );

  return { printingEntryId, printError, printEvolution };
};
