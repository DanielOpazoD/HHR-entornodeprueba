import { useCallback, useEffect, useRef, useState } from 'react';
import { subscribeVisibleMinute } from '@/hooks/subscribeVisibleMinute';
import { recordCudyrOperation } from '@/features/cudyr/report/cudyrOperationTelemetry';
import {
  monthlyRecoveryWindow,
  recoverCudyrMonthlyReports,
  type MonthlyRecoveryProgress,
  type MonthlyRecoveryResult,
} from '@/features/cudyr/recovery/cudyrMonthlyRecovery';

export interface CudyrMonthlyRecoveryState {
  closed: boolean;
  busy: boolean;
  stopping: boolean;
  progress: MonthlyRecoveryProgress[];
  result: MonthlyRecoveryResult | null;
  error: string;
  dismissed: boolean;
  start: () => Promise<void>;
  stop: () => void;
  dismiss: () => void;
}

interface ScopedRecoveryState {
  scopeKey: string;
  opId: number;
  busy: boolean;
  stopping: boolean;
  progress: MonthlyRecoveryProgress[];
  result: MonthlyRecoveryResult | null;
  error: string;
  dismissed: boolean;
}

const emptyState = (scopeKey: string, opId = 0): ScopedRecoveryState => ({
  scopeKey,
  opId,
  busy: false,
  stopping: false,
  progress: [],
  result: null,
  error: '',
  dismissed: false,
});

export const useCudyrMonthlyRecovery = ({
  month,
  sessionKey = '',
  disabled = false,
  onSaved,
}: {
  month: string;
  sessionKey?: string;
  disabled?: boolean;
  onSaved: () => void;
}): CudyrMonthlyRecoveryState => {
  const scopeKey = `${sessionKey}:${month}`;
  const [prevScopeKey, setPrevScopeKey] = useState(scopeKey);
  const [state, setState] = useState<ScopedRecoveryState>(() => emptyState(scopeKey));
  if (prevScopeKey !== scopeKey) {
    setPrevScopeKey(scopeKey);
    setState(emptyState(scopeKey));
  }
  const active = useRef<{ controller: AbortController; opId: number } | null>(null);
  const nextOpId = useRef(0);
  const mounted = useRef(true);
  const onSavedRef = useRef(onSaved);

  useEffect(() => {
    onSavedRef.current = onSaved;
  }, [onSaved]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.controller.abort();
      active.current = null;
    };
  }, []);

  useEffect(() => {
    return () => {
      active.current?.controller.abort();
      active.current = null;
    };
  }, [scopeKey]);

  const [closed, setClosed] = useState(() => Boolean(monthlyRecoveryWindow(month)));
  useEffect(() => {
    const update = () => {
      const next = Boolean(monthlyRecoveryWindow(month));
      setClosed(next);
      return next;
    };
    if (update()) return;
    const unsubscribe = subscribeVisibleMinute(() => {
      if (update()) unsubscribe();
    });
    return unsubscribe;
  }, [month]);

  const current = state.scopeKey === scopeKey ? state : emptyState(scopeKey);

  const start = useCallback(async () => {
    if (active.current || !closed || disabled) return;
    const startedAt = performance.now();
    const controller = new AbortController();
    const opId = ++nextOpId.current;
    active.current = { controller, opId };
    setState({
      scopeKey,
      opId,
      busy: true,
      stopping: false,
      dismissed: false,
      error: '',
      result: null,
      progress: [],
    });
    try {
      const value = await recoverCudyrMonthlyReports(month, controller.signal, item => {
        if (!controller.signal.aborted && active.current?.opId === opId) {
          setState(previous => {
            if (previous.opId !== opId || previous.scopeKey !== scopeKey) return previous;
            return {
              ...previous,
              progress: [
                item,
                ...previous.progress.filter(p => p.reportMonth !== item.reportMonth),
              ],
            };
          });
        }
      });
      if (!controller.signal.aborted && active.current?.opId === opId) {
        setState(previous =>
          previous.opId === opId && previous.scopeKey === scopeKey
            ? { ...previous, result: value }
            : previous
        );
        onSavedRef.current();
        recordCudyrOperation(
          'cudyr_monthly_recovery',
          startedAt,
          value.failures.length ||
            value.verificationError ||
            value.remainingDays?.length ||
            value.verificationResult?.censusIncomplete
            ? 'partial'
            : 'success',
          {
            recordCount: value.recovered,
            unchangedCount: value.reused,
            failedCount: value.failures.length,
          }
        );
      }
    } catch (e) {
      if (!controller.signal.aborted && active.current?.opId === opId) {
        recordCudyrOperation('cudyr_monthly_recovery', startedAt, 'failed');
        const message = e instanceof Error ? e.message : 'No se pudo consultar el archivo.';
        setState(previous =>
          previous.opId === opId && previous.scopeKey === scopeKey
            ? { ...previous, error: message }
            : previous
        );
      }
    } finally {
      if (active.current?.opId === opId) active.current = null;
      if (mounted.current) {
        setState(previous => {
          if (previous.opId !== opId || previous.scopeKey !== scopeKey) return previous;
          if (controller.signal.aborted) {
            return {
              ...previous,
              busy: false,
              stopping: false,
              progress: previous.progress.filter(item => item.status !== 'reading'),
              error:
                'Actualización detenida. Puedes reanudarla sin perder los respaldos confirmados.',
            };
          }
          return { ...previous, busy: false };
        });
      }
    }
  }, [closed, disabled, month, scopeKey]);

  const stop = useCallback(() => {
    const running = active.current;
    if (!running) return;
    running.controller.abort();
    setState(previous =>
      previous.opId === running.opId && previous.scopeKey === scopeKey
        ? {
            ...previous,
            stopping: true,
            error:
              'Deteniendo: se espera la respuesta del guardado en curso antes de permitir otro intento.',
          }
        : previous
    );
  }, [scopeKey]);

  const dismiss = useCallback(() => {
    setState(previous => ({
      ...(previous.scopeKey === scopeKey ? previous : emptyState(scopeKey)),
      dismissed: true,
    }));
  }, [scopeKey]);

  return {
    closed,
    busy: current.busy,
    stopping: current.stopping,
    progress: current.progress,
    result: current.result,
    error: current.error,
    dismissed: current.dismissed,
    start,
    stop,
    dismiss,
  };
};
