import { useCallback, useEffect, useRef, useState } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

export interface StayVitalsSource {
  encounterId?: string;
  admissionDate?: string;
  censusDate?: string;
}

export type StayVitalsState =
  | { phase: 'idle' | 'loading' }
  | { phase: 'error'; message: string }
  | { phase: 'ready'; records: PatientVitalSigns[]; complete: boolean; readAt: string };

const IDLE: StayVitalsState = { phase: 'idle' };
const FAILED = 'No se pudo leer la estadía en Eloísa.';

/** The stay lives in this window only: another patient, day or session starts again from nothing. */
export const useStayVitals = ({ encounterId, admissionDate, censusDate }: StayVitalsSource) => {
  const epoch = useSessionEpoch();
  const scope = JSON.stringify([epoch, encounterId, admissionDate, censusDate]);
  const [answer, setAnswer] = useState<{ scope: string; state: StayVitalsState } | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [scope]);

  const cancel = useCallback(() => {
    request.current?.abort();
    setAnswer(null);
  }, []);

  const load = useCallback(
    (stored: PatientVitalSigns[], onReady: () => void) => {
      if (!encounterId || !admissionDate || !censusDate) return;
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      const isSessionShown = sessionEpochGuard(epoch);
      const settle = (state: StayVitalsState) => {
        if (controller.signal.aborted || !isSessionShown()) return;
        setAnswer({ scope, state });
        if (state.phase === 'ready') onReady();
      };
      setAnswer({ scope, state: { phase: 'loading' } });
      import('@/features/rayen-import/stay-vitals')
        .then(({ readStayVitals }) =>
          readStayVitals({ encounterId, admissionDate, censusDate, stored }, controller.signal)
        )
        .then(result =>
          settle(
            result.status === 'error'
              ? { phase: 'error', message: result.message }
              : {
                  phase: 'ready',
                  records: result.records,
                  complete: result.complete,
                  readAt: calendarStampInClinicalTimeZone().hhmm,
                }
          )
        )
        .catch(() => settle({ phase: 'error', message: FAILED }));
    },
    [encounterId, admissionDate, censusDate, epoch, scope]
  );

  return {
    state: answer?.scope === scope ? answer.state : IDLE,
    available:
      /^\d+$/.test(encounterId ?? '') &&
      /^\d{4}-\d{2}-\d{2}$/.test(admissionDate ?? '') &&
      Boolean(censusDate),
    load,
    cancel,
  };
};
