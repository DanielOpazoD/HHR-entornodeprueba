import { useCallback, useLayoutEffect, useRef } from 'react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { sessionEpochGuard } from '@/services/session/sessionStorageTransition';

/** A delayed print belongs to the dialog, selection and session that requested it. */
export const usePrintGuard = (selection: string | undefined) => {
  const epoch = useSessionEpoch();
  const generation = useRef(0);
  useLayoutEffect(
    () => () => {
      generation.current++;
    },
    [selection]
  );
  return useCallback(() => {
    const request = ++generation.current;
    const sameSession = sessionEpochGuard(epoch);
    return () => request === generation.current && sameSession();
  }, [epoch]);
};
