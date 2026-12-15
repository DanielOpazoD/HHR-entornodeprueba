import { createElement, Suspense, useState } from 'react';
import { createComponentLoader } from '@/components/ui/createComponentLoader';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { Bed, ChartNoAxesCombined } from 'lucide-react';
import { CombinedSummaryCard } from '@/features/census/components/SummaryCard';
import type { ComponentProps } from 'react';
import { SectionErrorBoundary } from '@/components/shared/SectionErrorBoundary';

// Render immediately when ready. Only a failed import needs the retry boundary.
const { useLoaded: useMonthlyCudyr, load } = createComponentLoader(() =>
  import('@/features/cudyr/public').then(module => module.CudyrMonthlyIndicator)
);
const RecoverMonthlyCudyr = lazyWithRetry(load);

const loading = (
  <div
    role="status"
    className="census-toolbar-card min-h-[76px] rounded-lg border bg-white p-2.5 text-xs text-slate-500"
  >
    Leyendo CUDYR…
  </div>
);

export const CensusSummarySwitcher = ({
  date,
  ...summary
}: ComponentProps<typeof CombinedSummaryCard> & { date: string }) => {
  const [monthly, setMonthly] = useState(false);
  const [opened, setOpened] = useState(false);
  const MonthlyCudyr = useMonthlyCudyr(opened);
  return (
    <div
      className="relative min-w-0 w-[340px] max-w-full self-stretch"
      data-testid="census-summary-switcher"
    >
      <button
        type="button"
        aria-pressed={monthly}
        aria-label={monthly ? 'Mostrar camas y movimientos' : 'Mostrar cumplimiento CUDYR mensual'}
        title={monthly ? 'Camas y movimientos' : 'Cumplimiento CUDYR mensual'}
        onClick={() => {
          setMonthly(value => !value);
          setOpened(true);
        }}
        className={`absolute right-1 ${monthly ? 'top-1' : 'top-0'} z-10 inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-teal-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 print:hidden`}
      >
        {monthly ? (
          <Bed size={14} aria-hidden="true" />
        ) : (
          <ChartNoAxesCombined size={13} aria-hidden="true" />
        )}
      </button>
      <div hidden={monthly} className="h-full [&>div]:h-full">
        <CombinedSummaryCard {...summary} />
      </div>
      {opened && (
        <div hidden={!monthly} className="h-full">
          <SectionErrorBoundary sectionName="Cumplimiento CUDYR" fallbackHeight="76px">
            <Suspense fallback={loading}>
              {MonthlyCudyr === undefined
                ? loading
                : createElement(MonthlyCudyr ?? RecoverMonthlyCudyr, { date })}
            </Suspense>
          </SectionErrorBoundary>
        </div>
      )}
    </div>
  );
};
