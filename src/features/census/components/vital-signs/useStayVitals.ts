/** Reads of this window straight from Eloísa: asked for, cancellable and never stored. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import type { StayFluidBalance } from '@/features/rayen-import/stay-vitals';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

export interface StayVitalsSource {
  encounterId?: string;
  admissionDate?: string;
  censusDate?: string;
}

type ReadState<T> =
  | { phase: 'idle' | 'loading' }
  | { phase: 'error'; message: string }
  | ({ phase: 'ready'; readAt: string } & T);

type StayVitals = { records: PatientVitalSigns[]; complete: boolean };
export type StayVitalsState = ReadState<StayVitals>;
export type FluidBalanceState = ReadState<StayFluidBalance & { lookbackDays: number }>;

const isEncounter = (encounterId: string | undefined): encounterId is string =>
  /^\d+$/.test(encounterId ?? '');

/** The answer lives in this window only: another patient, day or session starts from nothing. */
const useEloisaRead = <T extends object>(source: readonly unknown[], failed: string) => {
  const epoch = useSessionEpoch();
  const scope = JSON.stringify([epoch, ...source]);
  const [answer, setAnswer] = useState<{ scope: string; state: ReadState<T> } | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [scope]);

  const cancel = useCallback(() => {
    request.current?.abort();
    setAnswer(null);
  }, []);

  const start = useCallback(
    (
      read: (
        signal: AbortSignal
      ) => Promise<({ status: 'ready' } & T) | { status: 'error'; message: string }>,
      onReady?: () => void
    ) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const isSessionShown = sessionEpochGuard(epoch);
      const settle = (state: ReadState<T>) => {
        if (controller.signal.aborted || !isSessionShown()) return;
        setAnswer({ scope, state });
        if (state.phase === 'ready') onReady?.();
      };
      setAnswer({ scope, state: { phase: 'loading' } });
      read(controller.signal)
        .then(result =>
          settle(
            result.status === 'error'
              ? { phase: 'error', message: result.message }
              : { ...result, phase: 'ready', readAt: calendarStampInClinicalTimeZone().hhmm }
          )
        )
        .catch(() => settle({ phase: 'error', message: failed }));
    },
    [epoch, failed, scope]
  );

  const state: ReadState<T> = answer?.scope === scope ? answer.state : { phase: 'idle' };
  return { state, start, cancel };
};

export const useStayVitals = ({ encounterId, admissionDate, censusDate }: StayVitalsSource) => {
  const { state, start, cancel } = useEloisaRead<StayVitals>(
    [encounterId, admissionDate, censusDate],
    'No se pudo leer la estadía en Eloísa.'
  );
  const load = (stored: PatientVitalSigns[], onReady: () => void) => {
    if (!encounterId || !admissionDate || !censusDate) return;
    start(async signal => {
      const { readStayVitals } = await import('@/features/rayen-import/stay-vitals');
      return readStayVitals({ encounterId, admissionDate, censusDate, stored }, signal);
    }, onReady);
  };
  return {
    state,
    available:
      isEncounter(encounterId) &&
      /^\d{4}-\d{2}-\d{2}$/.test(admissionDate ?? '') &&
      Boolean(censusDate),
    load,
    cancel,
  };
};

export const useFluidBalance = ({ encounterId, censusDate }: StayVitalsSource) => {
  const { state, start, cancel } = useEloisaRead<StayFluidBalance & { lookbackDays: number }>(
    [encounterId, censusDate],
    'No se pudo leer el balance en Eloísa.'
  );
  const load = useCallback(
    (lookbackDays: number) => {
      if (!isEncounter(encounterId) || !censusDate) return;
      start(async signal => {
        const { readStayFluidBalance } = await import('@/features/rayen-import/stay-vitals');
        const result = await readStayFluidBalance(
          { encounterId, censusDate, lookbackDays },
          signal
        );
        return result.status === 'ready' ? { ...result, lookbackDays } : result;
      });
    },
    [encounterId, censusDate, start]
  );
  return { state, available: isEncounter(encounterId) && Boolean(censusDate), load, cancel };
};
