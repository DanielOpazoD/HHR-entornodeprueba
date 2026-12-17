import { useLatestRef } from '@/hooks/useLatestRef';
import { useCallback, useEffect, useRef } from 'react';
import { createScopedLogger } from '@/services/utils/loggerScope';

const singleFlightLogger = createScopedLogger('SingleFlightAsyncCommand');

interface SingleFlightCommandRunner {
  runSingleFlight: (task: () => Promise<void>) => boolean;
  isMounted: () => boolean;
}

export const useSingleFlightAsyncCommand = (): SingleFlightCommandRunner => {
  const isMountedRef = useRef(true);
  const isInFlightRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
      isInFlightRef.current = false;
    };
  }, []);

  const isMounted = useCallback(() => isMountedRef.current, []);

  const runSingleFlight = useCallback((task: () => Promise<void>): boolean => {
    if (isInFlightRef.current) {
      return false;
    }

    isInFlightRef.current = true;
    void (async () => {
      try {
        await task();
      } catch (error) {
        singleFlightLogger.error('Single-flight async command failed', error);
      } finally {
        isInFlightRef.current = false;
      }
    })();
    return true;
  }, []);

  return {
    runSingleFlight,
    isMounted,
  };
};

export const useCensusModalCommand = <TInput>(
  run: (data: TInput | undefined, isMounted: () => boolean) => Promise<void>
): ((data?: TInput) => void) => {
  const { runSingleFlight, isMounted } = useSingleFlightAsyncCommand();
  const runRef = useLatestRef(run);

  return useCallback(
    (data?: TInput) => {
      runSingleFlight(() => runRef.current(data, isMounted));
    },
    [isMounted, runRef, runSingleFlight]
  );
};
