import { Suspense, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { FlaskConical } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { useCensusToolbarMenuViewsTarget } from '@/context/CensusToolbarMenuTargetContext';
import { DATE_STRIP_QUICK_ACTION_BASE_CLASS } from '@/shared/ui/dateStripQuickActionStyles';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { buildCensusLaboratoryCohort } from '@/features/census/controllers/censusLaboratoryController';
import type { UnifiedBedRow } from '@/features/census/types/censusTableTypes';
import type { PatientData } from '@/types/domain/patient';
import type { CensusLabDateRange } from '@/shared/contracts/censusLaboratory';

const Inbox = lazyWithRetry(() =>
  import('@/features/laboratory/census-inbox').then(module => ({
    default: module.CensusLaboratoryInbox,
  }))
);

export const CensusLaboratoryMenuEntry = ({
  unifiedRows,
  beds,
  censusDate,
}: {
  unifiedRows: readonly UnifiedBedRow[];
  beds: Record<string, PatientData>;
  censusDate: string;
}) => {
  const target = useCensusToolbarMenuViewsTarget();
  const { currentUser } = useAuth();
  const epoch = useSessionEpoch();
  const scope = `${currentUser?.uid}:${currentUser?.role}:${epoch}:${censusDate}`;
  const [opened, setOpened] = useState<string | null>(null);
  const [period, setPeriod] = useState<{ scope: string; range?: CensusLabDateRange } | null>(null);
  const isOpen = opened === scope;
  const cohort = useMemo(
    () => (isOpen ? buildCensusLaboratoryCohort(unifiedRows, beds, censusDate) : null),
    [isOpen, unifiedRows, beds, censusDate]
  );
  return (
    <>
      {target &&
        createPortal(
          <button
            type="button"
            data-census-menu-action
            data-testid="census-laboratory-menu-entry"
            className={`${DATE_STRIP_QUICK_ACTION_BASE_CLASS} border-teal-200 bg-teal-50 text-teal-800 hover:bg-teal-100`}
            onClick={() => setOpened(scope)}
          >
            <FlaskConical size={13} aria-hidden="true" />
            <span>Resultados nuevos</span>
          </button>,
          target
        )}
      {isOpen && cohort && (
        <Suspense
          fallback={
            <p role="status">
              Abriendo resultados del censo…{' '}
              <button onClick={() => setOpened(null)}>Cancelar apertura</button>
            </p>
          }
        >
          <Inbox
            patients={cohort.patients}
            excluded={cohort.excluded}
            censusDate={censusDate}
            dateRange={period?.scope === scope ? period.range : undefined}
            onDateRangeChange={range => setPeriod({ scope, range })}
            onClose={() => setOpened(null)}
          />
        </Suspense>
      )}
    </>
  );
};
