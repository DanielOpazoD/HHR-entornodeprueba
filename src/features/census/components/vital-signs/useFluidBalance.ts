/** The balance of a stay: what HHR keeps, brought up to date from Eloísa, and the weight used. */
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AuthContext } from '@/context/AuthContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import {
  extendWithSavedDays,
  readingFromSavedDays,
  readSavedFluidBalance,
  saveFluidBalanceReading,
  savePatientWeight,
  type FluidBalanceReading,
  type StoredFluidBalance,
} from '@/services/repositories/fluidBalanceArchive';
import { onSessionChange, sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { canSaveFluidBalance } from '@/shared/access/operationalAccessPolicy';
import { keepManualDiuresis } from './useManualDiuresis';

export type FluidBalanceState =
  | { phase: 'idle' | 'loading' }
  | { phase: 'error'; message: string }
  | ({
      phase: 'ready';
      lookbackDays: number;
      /** Saved records: known only until this hospital moment. */
      readUntil?: number;
      /** Eloísa is still being read, or why it could not be. */
      reading?: boolean;
      failure?: string;
      /** What HHR keeps could not be read: what was added by hand may be missing. */
      lacksSaved?: boolean;
    } & FluidBalanceReading);

const isEncounter = (encounterId: string | undefined): encounterId is string =>
  /^\d+$/.test(encounterId ?? '');

/**
 * Weights by encounter, for this session; `unsaved` are the ones only this tab knows, and `failed`
 * the ones that should have been saved.
 */
const weights = new Map<string, number | null>();
const unsaved = new Set<string>();
const failed = new Set<string>();
const weightListeners = new Set<() => void>();
const announceWeights = () => weightListeners.forEach(listener => listener());
const onWeightChange = (listener: () => void) => {
  weightListeners.add(listener);
  return () => void weightListeners.delete(listener);
};
onSessionChange(() => {
  weights.clear();
  unsaved.clear();
  failed.clear();
  announceWeights();
});

/** Another patient, day or session starts from nothing. */
export const useFluidBalance = ({
  encounterId,
  censusDate,
}: {
  encounterId?: string;
  censusDate?: string;
}) => {
  const epoch = useSessionEpoch();
  const canSave = canSaveFluidBalance(useContext(AuthContext)?.role);
  const scope = JSON.stringify([epoch, encounterId, censusDate]);
  const [answer, setAnswer] = useState<{ scope: string; state: FluidBalanceState } | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [scope]);

  const cancel = useCallback(() => {
    request.current?.abort();
    setAnswer(null);
  }, []);

  const load = useCallback(
    async (lookbackDays: number) => {
      if (!isEncounter(encounterId) || !censusDate) return;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const isSessionShown = sessionEpochGuard(epoch);
      const isShown = () => !controller.signal.aborted && isSessionShown();
      const settle = (state: FluidBalanceState) => {
        if (isShown()) setAnswer({ scope, state });
      };
      // While it updates, a balance already on screen stays there.
      setAnswer(current =>
        current?.scope === scope && current.state.phase === 'ready'
          ? { scope, state: { ...current.state, lookbackDays, reading: true, failure: undefined } }
          : { scope, state: { phase: 'loading' } }
      );

      let live: FluidBalanceReading | null = null;
      let kept: StoredFluidBalance | null = null;
      let lacksSaved = false;
      const showSaved = (stored: StoredFluidBalance | null, rest: object): boolean => {
        const saved = readingFromSavedDays(stored, censusDate);
        if (saved) settle({ phase: 'ready', lookbackDays, ...saved, ...rest });
        return saved !== null;
      };
      const showLive = (reading: FluidBalanceReading, stored: StoredFluidBalance | null) =>
        settle({
          phase: 'ready',
          lookbackDays,
          lacksSaved,
          ...extendWithSavedDays(reading, stored),
        });
      const saved = readSavedFluidBalance(encounterId)
        .catch(() => {
          lacksSaved = isFirestoreEnabled();
          return null;
        })
        .then(stored => {
          kept = stored;
          if (!isShown()) return stored;
          if (stored) keepManualDiuresis(encounterId, stored.manual);
          if (stored && !unsaved.has(encounterId)) {
            weights.set(encounterId, stored.weightKg);
            announceWeights();
          }
          if (live) showLive(live, stored);
          else showSaved(stored, { reading: true });
          return stored;
        });

      let failure = 'No se pudo leer el balance en Eloísa.';
      try {
        const { readStayFluidBalance } = await import('@/features/rayen-import/stay-vitals');
        const result = await readStayFluidBalance(
          { encounterId, censusDate, lookbackDays },
          controller.signal
        );
        if (result.status === 'ready') {
          live = {
            records: result.records,
            unread: result.unread,
            windowStart: result.windowStart,
          };
        } else failure = result.message;
      } catch {
        /* The general message above says it. */
      }
      if (!isShown()) return;
      if (!live) {
        const stored = await saved;
        if (!showSaved(stored, { failure })) settle({ phase: 'error', message: failure });
        return;
      }
      // Whichever answers last joins both: the saved days go before what Eloísa still gives.
      showLive(live, kept);
      await saved;
      if (!canSave || !isShown()) return;
      // Best effort: the next read saves what this one could not.
      await saveFluidBalanceReading(encounterId, censusDate, live).catch(() => undefined);
    },
    [encounterId, censusDate, epoch, scope, canSave]
  );

  const state: FluidBalanceState = answer?.scope === scope ? answer.state : { phase: 'idle' };
  return { state, available: isEncounter(encounterId) && Boolean(censusDate), load, cancel };
};

/** Always the weight of the encounter on screen, even if the patient changes under the window. */
export const usePatientWeight = (encounterId = '') => {
  const isKept = canSaveFluidBalance(useContext(AuthContext)?.role);
  const weightKg = useSyncExternalStore(onWeightChange, () => weights.get(encounterId) ?? null);
  const hasFailed = useSyncExternalStore(onWeightChange, () => failed.has(encounterId));
  const save = (next: number | null) => {
    if (!encounterId) return;
    weights.set(encounterId, next);
    unsaved.add(encounterId);
    failed.delete(encounterId);
    announceWeights();
    if (!isKept) return;
    const isSameSession = sessionEpochGuard();
    savePatientWeight(encounterId, next).then(
      () => {
        if (isSameSession() && weights.get(encounterId) === next) unsaved.delete(encounterId);
      },
      () => {
        if (!isSameSession() || weights.get(encounterId) !== next) return;
        failed.add(encounterId);
        announceWeights();
      }
    );
  };
  return { weightKg, save, isKept, hasFailed };
};
