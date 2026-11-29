import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/config/queryClient';
import { CensusLoadingState } from '@/components/ui/CensusLoadingState';

/** A deadline changes presentation only; it never grants permission to create a day. */
export const CensusBootstrapRecovery = ({ date, failed }: { date: string; failed: boolean }) => {
  const queryClient = useQueryClient();
  const [deadlineReached, setDeadlineReached] = useState(false);

  useEffect(() => {
    if (failed || deadlineReached) return;
    const timeout = window.setTimeout(() => setDeadlineReached(true), 15_000);
    return () => window.clearTimeout(timeout);
  }, [failed, deadlineReached]);

  if (!failed && !deadlineReached) {
    return <CensusLoadingState />;
  }

  return (
    <div
      className="mx-auto mt-8 max-w-lg rounded-lg border border-amber-200 bg-amber-50 p-5 text-center"
      role="alert"
    >
      <p>No se pudo comprobar si existe un censo para esta fecha.</p>
      <p className="mt-2 text-sm">
        Revisa tu conexión y vuelve a intentarlo. La copia seguirá bloqueada hasta confirmar que el
        día está vacío.
      </p>
      <button
        type="button"
        className="mt-4 rounded-lg bg-teal-700 px-4 py-2 text-white"
        onClick={() => {
          setDeadlineReached(false);
          void queryClient.resetQueries({
            queryKey: queryKeys.dailyRecord.byDate(date),
            exact: true,
          });
        }}
      >
        Reintentar
      </button>
    </div>
  );
};
